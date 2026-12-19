"""全局配置与路径定义。"""
from __future__ import annotations

import os
from pathlib import Path

from .cloud_access import is_cloud_mode

BASE_DIR = Path(__file__).resolve().parent.parent

# 云端使用持久化卷，本机继续使用项目内的数据目录。
_default_data_dir = Path("/mnt/workspace/researchtrace") if is_cloud_mode() else BASE_DIR / "data"
DATA_DIR = Path(os.getenv("RESEARCHFLOW_DATA_DIR", "").strip() or _default_data_dir).expanduser()
UPLOAD_DIR = DATA_DIR / "uploads"
DB_PATH = DATA_DIR / "researchflow.db"

APP_NAME = "研迹ResearchTrace"
APP_TAGLINE = "从关键词到原文，每个结论都有出处。"

# 本地服务监听端口，可通过环境变量覆盖
DEFAULT_PORT = int(os.environ.get("RESEARCHFLOW_PORT", "8501"))


def ensure_dirs() -> None:
    """确保运行所需的目录存在。"""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
