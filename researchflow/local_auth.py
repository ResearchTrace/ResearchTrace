"""Opt-in Windows storage for this provider's local model configuration."""
from __future__ import annotations

import ctypes
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit

from .cloud_access import is_authorized, is_cloud_mode
from .hualong import DEFAULT_BASE_URL, DEFAULT_MODEL, ModelServiceError, PROVIDER_ID, configuration_signature, validate_configuration

_FIELDS = ("api_key", "endpoint", "model_id")
_STATE_FIELDS = (*_FIELDS, "verified_for", "verified_at", "last_error", "local_version", "notice")
_RECORD_VERSION = 1


class Blob(ctypes.Structure):
    _fields_ = [("size", w.DWORD), ("data", ctypes.c_void_p)]


def _protect(data: bytes, decrypt: bool = False) -> bytes:
    # DPAPI binds ciphertext to the current Windows user, without machine-wide scope.
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    source = ctypes.create_string_buffer(data)
    buf = Blob(len(data), ctypes.addressof(source))
    out = Blob()
    crypt.CryptProtectData.argtypes = [ctypes.POINTER(Blob), w.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, w.DWORD, ctypes.POINTER(Blob)]
    crypt.CryptProtectData.restype = w.BOOL
    crypt.CryptUnprotectData.argtypes = [ctypes.POINTER(Blob), ctypes.POINTER(w.LPWSTR), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, w.DWORD, ctypes.POINTER(Blob)]
    crypt.CryptUnprotectData.restype = w.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    fn = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    if not fn(ctypes.byref(buf), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError("Windows 无法处理本机配置。")
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        ctypes.memset(out.data, 0, out.size)
        kernel.LocalFree(ctypes.c_void_p(out.data))


def location(st) -> Path | None:
    if os.name != "nt" or not os.getenv("LOCALAPPDATA"):
        return None
    ctx = getattr(st, "context", None)
    address = getattr(ctx, "ip_address", None)
    if address is None:
        # Streamlit 1.68 hides loopback addresses from st.context.ip_address.
        # Verify the actual websocket peer before enabling local key sharing.
        try:
            from streamlit.runtime.context import _get_client_context
            client = _get_client_context()
            address = getattr(client, "remote_ip", None)
        except (ImportError, AttributeError, RuntimeError):
            return None
    if address not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
        return None
    try:
        host = ctx.headers.get("Host", "")
        parsed = urlsplit("//" + host)
        if (parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
                or parsed.username is not None or parsed.password is not None
                or parsed.path or parsed.query or parsed.fragment):
            return None
    except (AttributeError, TypeError, ValueError):
        return None
    return Path(os.environ["LOCALAPPDATA"]) / "ResearchFlow" / "hualong-config-v1.bin"


def configuration(state) -> tuple[str, str, str]:
    return tuple(str(state.get("hualong_" + key) or "").strip() for key in _FIELDS)


def apply_configuration(state, key: str, endpoint: str, model: str) -> None:
    key, endpoint, model = validate_configuration(key, endpoint, model, allow_partial=True)
    before = configuration(state)
    after = (key, endpoint, model)
    if before != after:
        for field in ("verified_for", "verified_at", "last_error", "local_version"):
            state.pop("hualong_" + field, None)
    for name, value in zip(_FIELDS, after):
        state["hualong_" + name] = value
    state.pop("hualong_notice", None)
    state.pop("hualong_paused", None)
    state["hualong_reset_form"] = True


def save(path: Path, state) -> None:
    values = validate_configuration(*configuration(state), allow_partial=True)
    record = dict(version=_RECORD_VERSION, provider=PROVIDER_ID, **dict(zip(_FIELDS, values)))
    encrypted = _protect(json.dumps(record, ensure_ascii=False).encode("utf-8"))
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            temp_name = temp.name
            temp.write(encrypted)
        os.replace(temp_name, path)
    finally:
        if temp_name:
            Path(temp_name).unlink(missing_ok=True)
    state["hualong_local_version"] = path.stat().st_mtime_ns
    state.pop("hualong_notice", None)


def clear(state) -> None:
    for name in _STATE_FIELDS:
        state.pop("hualong_" + name, None)
    state["hualong_paused"] = True
    # Apply resets on the next render, before Streamlit instantiates form widgets.
    state["hualong_reset_form"] = True


def restore(path: Path | None, state) -> None:
    if path is None or state.get("hualong_paused"):
        return
    try:
        version = path.stat().st_mtime_ns if path.is_file() else None
        previous = state.get("hualong_local_version")
        if previous and previous != version:
            clear(state)
            state["hualong_notice"] = "本机模型配置已变更。"
            return
        if not version or state.get("hualong_api_key"):
            return
        if path.stat().st_size > 65536:
            raise ValueError
        record = json.loads(_protect(path.read_bytes(), decrypt=True))
        if (not isinstance(record, dict) or record.get("version") != _RECORD_VERSION
                or record.get("provider") != PROVIDER_ID
                or not all(isinstance(record.get(name), str) for name in _FIELDS)):
            raise ValueError
        values = validate_configuration(*(record[name] for name in _FIELDS), allow_partial=True)
        apply_configuration(state, *values)
        state["hualong_local_version"] = version
        # Restored settings have not yet been validated by a call in this session.
        state.pop("hualong_verified_for", None)
        state.pop("hualong_verified_at", None)
    except (OSError, UnicodeError, ValueError, TypeError, KeyError, ModelServiceError):
        clear(state)
        state["hualong_notice"] = "本机模型配置暂不可用。"


def is_configured(state) -> bool:
    try:
        validate_configuration(*configuration(state))
        return True
    except ModelServiceError:
        return False


def is_verified(state) -> bool:
    return is_configured(state) and state.get("hualong_verified_for") == configuration_signature(*configuration(state))


def _initialize_cloud(st) -> None:
    state = st.session_state
    if not is_authorized(state):
        for field in _STATE_FIELDS:
            state.pop("hualong_" + field, None)
        return
    key = os.getenv("HUALONG_API_KEY", "").strip()
    if not key:
        for field in _STATE_FIELDS:
            state.pop("hualong_" + field, None)
        state["hualong_notice"] = "云端模型尚未配置。请设置 HUALONG_API_KEY 后重启空间。"
        return
    try:
        values = validate_configuration(
            key,
            os.getenv("HUALONG_ENDPOINT", "").strip() or DEFAULT_BASE_URL,
            os.getenv("HUALONG_MODEL_ID", "").strip() or DEFAULT_MODEL,
        )
    except ModelServiceError:
        for field in _STATE_FIELDS:
            state.pop("hualong_" + field, None)
        state["hualong_notice"] = "云端模型配置无效。请检查模型环境变量后重启空间。"
        return
    if configuration(state) != values:
        apply_configuration(state, *values)


def initialize(st) -> None:
    """Load local encrypted or cloud environment configuration without a settings page."""
    state = st.session_state
    for name in list(state):
        if name.startswith(("tokendance_", "td_", "hl_")):
            state.pop(name, None)
    if is_cloud_mode():
        _initialize_cloud(st)
        return
    path = location(st)
    if path is None:
        return
    try:
        current = path.stat().st_mtime_ns if path.is_file() else None
        if current and current != state.get("hualong_local_version"):
            for field in _STATE_FIELDS:
                state.pop("hualong_" + field, None)
            state.pop("hualong_paused", None)
        restore(path, state)
    except OSError:
        state["hualong_notice"] = "本机模型配置暂不可用。"
