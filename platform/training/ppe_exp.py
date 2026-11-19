"""YOLOX-S experiment for the worker's three-class PPE model."""

import json
import os
from pathlib import Path

from yolox.exp import Exp as BaseExp


class Exp(BaseExp):
    def __init__(self):
        super().__init__()
        self.exp_name = "siteguard_yolox_s"
        self.depth = 0.33
        self.width = 0.50
        self.num_classes = 3
        self.data_dir = os.getenv("PPE_DATASET")
        self.train_ann = "instances_train2017.json"
        self.val_ann = "instances_val2017.json"

        if self.data_dir:
            root = Path(self.data_dir).resolve()
            self.data_dir = str(root)
            for annotation in (self.train_ann, self.val_ann):
                path = root / "annotations" / annotation
                with path.open(encoding="utf-8") as file:
                    categories = json.load(file)["categories"]
                labels = [item["name"] for item in sorted(categories, key=lambda item: item["id"])]
                if labels != ["person", "hard hat", "safety vest"]:
                    raise ValueError(f"{path} must contain person, hard hat, safety vest in category-ID order")
