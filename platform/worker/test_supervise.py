import json
import subprocess
import unittest
from unittest.mock import MagicMock, patch

import supervise


class ModelSwitchTest(unittest.TestCase):
    @patch.dict(supervise.os.environ, {"WORKER_UNIT_IDS": "CCTV-000001,CCTV-000002,CCTV-000003"})
    def test_camera_groups_isolate_tools_and_disable_ungranted_inference(self):
        profile = {"format": "motion", "path": "", "tools": ["Motion"], "sampleMs": 1000}
        groups = supervise.camera_groups({"CCTV-000001": profile, "CCTV-000003": profile})
        self.assertEqual(groups[("motion", "", ("Motion",), 1000)], ["CCTV-000001", "CCTV-000003"])
        self.assertEqual(next(ids for key, ids in groups.items() if key[0] == "monitor"), ["CCTV-000002"])

    @patch.dict(supervise.os.environ, {"WORKER_MODEL_URL": "http://backend/worker-model"})
    def test_failed_model_validation_preserves_running_inference(self):
        first = {"format": "yolo11", "path": "/models/finalboss.onnx"}
        second = {"format": "yolox", "path": "/models/ppe.onnx"}
        response = MagicMock()
        response.__enter__.return_value.read.side_effect = [json.dumps(first), json.dumps(second)]
        worker = MagicMock()
        worker.poll.return_value = None
        failure = subprocess.CalledProcessError(1, ["siteguard-worker", "--check-model"])

        def finish_after_second_poll(_seconds):
            if check.call_count == 2:
                worker.terminate.assert_not_called()
                raise SystemExit

        with (
            patch.object(supervise.sys, "argv", ["supervise.py"]),
            patch.object(supervise.signal, "signal"),
            patch.object(supervise, "urlopen", return_value=response),
            patch.object(supervise.subprocess, "run", side_effect=[None, failure]) as check,
            patch.object(supervise.subprocess, "Popen", return_value=worker) as start,
            patch.object(supervise.time, "sleep", side_effect=finish_after_second_poll),
            self.assertRaises(SystemExit),
        ):
            supervise.main()

        self.assertEqual(check.call_count, 2)
        self.assertEqual(check.call_args.kwargs["env"]["MODEL_FORMAT"], "yolox")
        start.assert_called_once()
        self.assertEqual(start.call_args.kwargs["env"]["MODEL_FORMAT"], "yolo11")
