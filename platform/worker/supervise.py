"""Apply the Platform's persisted model selection to the inference process."""

import json
import os
import signal
import subprocess
import sys
import time
from urllib.request import urlopen


def model_environment(model):
    if model["format"] not in ("yolox", "yolo11") or not model["path"]:
        raise ValueError("invalid model selection")
    return dict(os.environ, MODEL_FORMAT=model["format"], MODEL_PATH=model["path"])


def stop_worker(worker):
    if worker is None or worker.poll() is not None:
        return
    worker.terminate()
    try:
        worker.wait(timeout=5)
    except subprocess.TimeoutExpired:
        worker.kill()
        worker.wait()


def camera_groups(profiles):
    units = os.getenv("WORKER_UNIT_IDS")
    ids = units.split(",") if units else [os.getenv("CAMERA_ID", "CAM-01")]
    groups = {}
    for camera in ids:
        profile = profiles.get(camera, {"format": "monitor", "path": "", "tools": []})
        key = (profile["format"], profile["path"], tuple(sorted(profile["tools"])), profile.get("sampleMs") or (5000 if profile["format"] == "online" else os.getenv("FRAME_INTERVAL_MS", "500")))
        groups.setdefault(key, []).append(camera)
    return groups


def supervise_cameras(url):
    running = {}
    try:
        while True:
            try:
                with urlopen(url, timeout=4) as response:
                    groups = camera_groups(json.load(response))
            except (OSError, ValueError, TypeError, KeyError) as error:
                print(f"worker operation=read_camera_profiles error={type(error).__name__}", flush=True)
                groups = {}
            for key, (ids, proc) in list(running.items()):
                if groups.get(key) != ids or proc.poll() is not None:
                    stop_worker(proc)
                    del running[key]
            for key, ids in groups.items():
                if key in running:
                    continue
                fmt, path, tools, interval = key
                env = dict(os.environ, MODEL_FORMAT=fmt, MODEL_PATH=path, DETECTION_TOOLS=",".join(tools), FRAME_INTERVAL_MS=str(interval))
                if os.getenv("WORKER_UNIT_IDS"):
                    env["WORKER_UNIT_IDS"] = ",".join(ids)
                print(f"worker operation=start_detection cameras={','.join(ids)} format={fmt} tools={tools}", flush=True)
                running[key] = (ids, subprocess.Popen(["siteguard-worker"], env=env))
            time.sleep(5)
    finally:
        for _, proc in running.values():
            stop_worker(proc)


def main():
    command = ["siteguard-worker"]
    if os.getenv("WORKER_CAMERAS_URL") and len(sys.argv) == 1:
        signal.signal(signal.SIGTERM, raise_exit)
        signal.signal(signal.SIGINT, raise_exit)
        supervise_cameras(os.environ["WORKER_CAMERAS_URL"])
        return
    url = os.getenv("WORKER_MODEL_URL")
    if not url or len(sys.argv) > 1:
        os.execvp(command[0], command + sys.argv[1:])
    signal.signal(signal.SIGTERM, raise_exit)
    signal.signal(signal.SIGINT, raise_exit)
    worker = None
    applied = None
    try:
        while True:
            delay = 5
            try:
                with urlopen(url, timeout=3) as response:
                    model = json.load(response)
                if model != applied:
                    environment = model_environment(model)
                    subprocess.run(command + ["--check-model"], env=environment, check=True, timeout=60)
                    stop_worker(worker)
                    worker = subprocess.Popen(command, env=environment)
                    applied = model
                    print(f"worker model switch applied format={model['format']}", flush=True)
            except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
                print(f"worker model refresh failed: {type(error).__name__}: {error}", flush=True)
                delay = 15
            if worker is not None and worker.poll() is not None:
                print(f"worker inference exited status={worker.returncode}", flush=True)
                worker = subprocess.Popen(command, env=model_environment(applied))
            time.sleep(delay)
    finally:
        stop_worker(worker)


def raise_exit(_signal, _frame):
    raise SystemExit(0)


if __name__ == "__main__":
    main()
