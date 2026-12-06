"""Strata 组件仓库：按版本目录管理 control 与 q4_lite 引擎，只保留当前+上一代。"""
import json
import shutil
from pathlib import Path

SHAPE = "q4_lite"


def dir_size(path: Path) -> int:
    total = 0
    try:
        for p in Path(path).rglob("*"):
            try:
                if p.is_file():
                    total += p.stat().st_size
            except OSError:
                continue
    except OSError:
        return total
    return total


def control_version(path: Path) -> str:
    try:
        return (Path(path) / "VERSION").read_text(encoding="utf-8-sig").strip()
    except OSError:
        return ""


def engine_version(path: Path) -> str:
    try:
        data = json.loads((Path(path) / "BUILD.json").read_text(encoding="utf-8-sig"))
        return str(data.get("version") or "")
    except (OSError, ValueError):
        return ""


class ComponentStore:
    def __init__(self, root):
        self.root = Path(root)

    @property
    def control_root(self) -> Path:
        return self.root / "control"

    @property
    def engine_root(self) -> Path:
        return self.root / "engines" / SHAPE

    def control_dir(self, version: str) -> Path:
        return self.control_root / version

    def engine_dir(self, version: str, variant: str) -> Path:
        return self.engine_root / f"{version}-{variant}"

    def list_controls(self) -> list:
        found = []
        try:
            children = sorted(self.control_root.iterdir())
        except OSError:
            return found
        for d in children:
            if d.is_dir():
                v = control_version(d)
                if v:
                    found.append({"version": v, "path": str(d),
                                  "size": dir_size(d)})
        return found

    def list_engines(self) -> list:
        found = []
        try:
            children = sorted(self.engine_root.iterdir())
        except OSError:
            return found
        for d in children:
            if d.is_dir():
                v = engine_version(d)
                if v:
                    found.append({"version": v, "path": str(d),
                                  "variant": d.name.split("-", 1)[-1]
                                  if "-" in d.name else "",
                                  "size": dir_size(d)})
        return found

    def prune(self, keep: list) -> None:
        """删除 keep 之外的版本目录（keep 传绝对路径字符串列表）。"""
        keep_paths = {str(Path(p).resolve()).lower() for p in keep if p}
        for base in (self.control_root, self.engine_root):
            try:
                children = list(base.iterdir())
            except OSError:
                continue
            for d in children:
                if not d.is_dir():
                    continue
                if str(d.resolve()).lower() in keep_paths:
                    continue
                shutil.rmtree(d, ignore_errors=True)
