import os
import unittest
from unittest.mock import patch

from supervise import camera_groups


class ChannelDiscoveryTest(unittest.TestCase):
    def test_existing_site_camera_keeps_its_own_worker_group(self):
        profile = {"format": "yolo11", "path": "/model", "tools": ["Person"]}
        with patch.dict(os.environ, {"WORKER_UNIT_IDS": "CCTV-000001", "UNIFIED_EXISTING_CAMERA_ID": "CAM-01"}, clear=True):
            groups = camera_groups({"CCTV-000001": profile, "CAM-01": profile})
        self.assertEqual(list(groups.values()), [["CCTV-000001"], ["CAM-01"]])

    def test_dynamic_channels_have_independent_workers_and_keep_the_static_group(self):
        first, second = "CH-" + "a" * 32, "CH-" + "b" * 32
        profile = {"format": "yolo11", "path": "/models/finalboss.onnx", "tools": ["Person"]}
        profiles = {first: profile, second: profile, "CCTV-000002": profile}
        with patch.dict(os.environ, {"REGISTRY_AUTO_DISCOVERY": "true", "WORKER_UNIT_IDS": "CCTV-000001"}, clear=True):
            active = camera_groups(profiles)
            reduced = camera_groups({second: profile})
        self.assertEqual(list(active.values()), [["CCTV-000001"], [first], [second]])
        self.assertEqual(len(reduced), 2)
        self.assertEqual({key: value for key, value in active.items() if value != [first]}, reduced)

    def test_legacy_modes_ignore_dynamic_profiles_until_enabled(self):
        with patch.dict(os.environ, {"CAMERA_ID": "CAM-01"}, clear=True):
            groups = camera_groups({"CH-" + "a" * 32: {"format": "monitor", "path": "", "tools": []}})
        self.assertEqual(list(groups.values()), [["CAM-01"]])
