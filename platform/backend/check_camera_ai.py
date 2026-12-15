"""Exercise scoped camera detection on a fresh, loopback-only Compose stack."""
import os
import argparse
from pathlib import Path
from secrets import token_hex
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

from check_roles import client


def wait_for(check, label, seconds=90):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            value = check()
            if value:
                return value
        except (OSError, AssertionError):
            pass
        time.sleep(1)
    raise RuntimeError(f"camera_ai_check operation={label} timed out")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--track-scene", action="store_true", help="Verify ByteTrack IDs on a looped CCTV test scene")
    options = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    project = "siteguard-ai-test-" + token_hex(4)
    owner_password = token_hex(20)
    env = dict(os.environ, PLATFORM_ADMIN_PASSWORD=owner_password, PLATFORM_SECURE_COOKIE="false",
               POSTGRES_PASSWORD=token_hex(20), CAMERA_ID="CAM-TEST", CAMERA_SOURCE="publisher",
               MODEL_FORMAT="yolo11", MODEL_PATH="/models/finalboss.onnx", DETECTOR_API_URL="")
    with tempfile.TemporaryDirectory() as temp:
        overlay = Path(temp) / "test.yaml"
        overlay.write_text("""services:
  backend:
    image: siteguard-backend
  worker:
    image: siteguard-worker
  frontend:
    image: siteguard-frontend
    ports: !override ["127.0.0.1::8080"]
  mediamtx:
    ports: !reset []
""", encoding="utf-8")
        compose = ["docker","compose","--profile","inference","-p",project,"-f","compose.yaml","-f",str(overlay)]
        def run(args, capture=False):
            return subprocess.run(args,cwd=root,env=env,check=True,text=True,
                                  stdout=subprocess.PIPE if capture else None).stdout
        publisher = project + "-source"
        started = False
        try:
            run(compose + ["up","-d","--no-build","frontend"])
            address = run(compose + ["port","frontend","8080"],True).strip()
            base = "http://" + address
            wait_for(lambda: urlopen(base,timeout=3).status == 200,"frontend")
            owner, admin, user = (client(base) for _ in range(3))
            owner_login = {"username":"admin","password":owner_password}
            wait_for(lambda: owner("POST","/api/v1/login",200,owner_login),"backend_login")
            run(compose + ["exec","-T","postgres","psql","-U","siteguard","-d","siteguard","-v","ON_ERROR_STOP=1","-c",
                           "INSERT INTO cameras (id,name,zone,media_path) VALUES "
                           "('CCTV-700001','Warehouse camera','Testing','approved_CCTV-700001'),"
                           "('CCTV-700002','Direct camera','Testing','direct-test')"])
            unit_cameras = {c["id"]: c for c in owner("GET","/api/v1/dashboard",200)["cameras"]}
            assert unit_cameras["CCTV-700001"]["unitId"] == "CCTV-700001"
            assert unit_cameras["CCTV-700002"]["unitId"] is None
            assert unit_cameras["CAM-TEST"]["unitId"] is None
            renamed = owner("PATCH","/api/v1/cameras/CCTV-700001",200,{"name":"Gate camera"})
            assert (renamed["name"], renamed["unitId"]) == ("Gate camera", "CCTV-700001")
            env["SITEGUARD_ROLE_TEST_PASSWORD"] = owner_password
            run([sys.executable, str(root/"platform/backend/check_roles.py"),"--url",base])
            admin_login = {"username":"lab-admin","password":token_hex(20)}
            user_login = {"username":"lab-user","password":token_hex(20)}
            owner("POST","/api/v1/accounts",201,{**admin_login,"role":"Admin"})
            admin("POST","/api/v1/login",200,admin_login)
            admin("POST","/api/v1/accounts",201,user_login)
            run(compose + ["exec","-T","postgres","psql","-U","siteguard","-d","siteguard","-v","ON_ERROR_STOP=1","-c",
                           "UPDATE platform_accounts SET features='{}' WHERE username='lab-user'"])
            user("POST","/api/v1/login",200,user_login)
            camera = "/api/v1/cameras/CAM-TEST"
            profile = {"modelId":"motion","tools":["Motion"],"sampleMs":500}
            grant = "/api/v1/accounts/lab-user/models"
            user("PUT",camera+"/detection",404,profile)
            owner("PUT",camera+"/assignment",200,{"username":"lab-user"})
            admin("PUT",camera+"/detection",403,profile)
            user("PUT",camera+"/detection",403,profile)
            admin("PUT",grant,403,{"models":["motion"]})
            owner("PUT",grant,204,{"models":["motion"]})
            assert owner("GET",grant,200) == ["motion"]
            assert [m["id"] for m in user("GET","/api/v1/dashboard",200)["models"]] == ["motion"]
            user("PUT",camera+"/detection",400,{**profile,"tools":["Car"]})
            user("PUT",camera+"/detection",400,{**profile,"sampleMs":0})
            if env.get("SITEGUARD_TEST_BROWSER"):
                env["SITEGUARD_TEST_USER"] = user_login["username"]
                env["SITEGUARD_TEST_PASSWORD"] = user_login["password"]
                run(["node",str(root/"frontend/dashboard/check-settings.mjs"),base])
                saved = next(c for c in user("GET","/api/v1/dashboard",200)["cameras"] if c["id"]=="CAM-TEST")
            else:
                saved = user("PUT",camera+"/detection",200,profile)
            assert saved["tools"] == ["Motion"] and saved["sampleMs"] == 500
            run(compose + ["up","-d","--no-build","worker"])
            run(["docker","run","-d","--rm","--name",publisher,"--network",project+"_default",
                 "--entrypoint","ffmpeg","bluenviron/mediamtx:1.12.3-ffmpeg","-hide_banner","-loglevel","error",
                 "-re","-f","lavfi","-i","testsrc2=size=640x360:rate=10","-threads","1","-c:v","libx264",
                 "-preset","ultrafast","-tune","zerolatency","-f","rtsp","-rtsp_transport","tcp","rtsp://mediamtx:8554/site"])
            started = True
            def detected():
                frame = user("GET",camera+"/detections",200)
                return frame and any(box["label"]=="Motion" for box in frame.get("objects") or [])
            wait_for(detected,"motion_overlay")
            def motion_event():
                incidents = user("GET","/api/v1/dashboard",200)["incidents"]
                return next((i for i in incidents if i["violation"]=="Motion detected"),None)
            event = wait_for(motion_event,"motion_incident")
            snapshot = user("GET",event["imageUrl"],200)
            assert snapshot.startswith(bytes.fromhex("FFD8")) and snapshot.endswith(bytes.fromhex("FFD9"))
            owner("PUT",grant,204,{"models":[]})
            user("PUT",camera+"/detection",403,profile)
            def stopped():
                frame = user("GET",camera+"/detections",200)
                return frame and not frame.get("objects") and not frame["people"]
            wait_for(lambda: "format=monitor" in run(compose + ["logs","--no-color","worker"],True),"worker_profile_revoked")
            wait_for(stopped,"revoke_to_monitor")
            if options.track_scene:
                track = {"modelId":"ppe-yolo11-bytetrack","tools":["Person"],"sampleMs":500}
                user("PUT",camera+"/detection",403,track)
                owner("PUT",grant,204,{"models":[track["modelId"]]})
                assert [m["id"] for m in user("GET","/api/v1/dashboard",200)["models"]] == [track["modelId"]]
                user("PUT",camera+"/detection",200,track)
                run(["docker","stop","-t","2",publisher])
                started = False
                source = root / "frontend/dashboard/public/feed/north-gate.jpg"
                run(["docker","run","-d","--rm","--name",publisher,"--network",project+"_default",
                     "--mount",f"type=bind,source={source},target=/scene.jpg,readonly",
                     "--entrypoint","ffmpeg","bluenviron/mediamtx:1.12.3-ffmpeg","-hide_banner","-loglevel","error",
                     "-re","-loop","1","-framerate","10","-i","/scene.jpg","-vf","crop=490:194:150:470,scale=980:388",
                     "-threads","1","-c:v","libx264","-pix_fmt","yuv420p","-preset","ultrafast","-tune","zerolatency",
                     "-f","rtsp","-rtsp_transport","tcp","rtsp://mediamtx:8554/site"])
                started = True
                def track_frame():
                    frame = user("GET",camera+"/detections",200)
                    ids = {box["track_id"] for box in (frame or {}).get("objects") or [] if box.get("track_id")}
                    return (frame["capturedAt"], ids) if ids else None
                first = wait_for(track_frame,"bytetrack_first_frame")
                def later_track():
                    next_frame = track_frame()
                    return next_frame and next_frame[0] != first[0] and next_frame[1].intersection(first[1])
                wait_for(later_track,"bytetrack_stable_id")
                print("ByteTrack grant and stable person ID passed over simulated RTSP.", flush=True)
            print("Camera AI passed: Unit ID, account scope, grants, tool validation, RTSP motion overlay, incident and revocation.")
        except Exception:
            subprocess.run(compose + ["logs","--tail","18","backend","worker"],cwd=root,env=env)
            raise
        finally:
            if started:
                subprocess.run(["docker","stop","-t","2",publisher],check=False)
            run(compose + ["down","-v"])


if __name__ == "__main__":
    main()
