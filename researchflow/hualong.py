"""华龙 AI 的可配置 OpenAI Chat Completions 适配器。

请求完整地址和模型 ID 必须来自用户在平台取得的调用示例。
不从密钥管理页面推测推理端点，也不自动探测其他协议。
"""
from __future__ import annotations

import hashlib
from http.client import HTTPException
import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROVIDER_ID = "hualong"
PROVIDER_NAME = "华龙 AI"
KEYS_URL = "https://api.hualong-ai.com/keys"
DEFAULT_BASE_URL = "https://api.hualong-ai.com/v1"
DEFAULT_MODEL = "gpt-6.3-astra"
API_HOST = "api.hualong-ai.com"
TIMEOUT_SECONDS = 90
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


class ModelServiceError(Exception):
    """可展示给用户的脱敏错误；不包含服务返回的原始正文。"""

    def __init__(self, message: str, *, status: int | None = None, category: str = "service"):
        super().__init__(message)
        self.status = status
        self.category = category


def validate_endpoint(value: str) -> str:
    """Only allow a user-provided HTTPS endpoint on the requested provider."""
    value = value.strip()
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ModelServiceError("请求地址格式无效，请复制华龙调用示例中的完整地址。", category="configuration") from None
    if (
        parsed.scheme != "https"
        or parsed.hostname != API_HOST
        or port not in (None, 443)
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or any(char.isspace() or ord(char) < 32 for char in value)
    ):
        raise ModelServiceError(
            "请使用华龙官方域名 api.hualong-ai.com 下的 HTTPS 请求地址，不要附带密钥、查询参数或片段。",
            category="configuration",
        )
    path = unquote(parsed.path).strip("/")
    if not path or path.split("/", 1)[0].casefold() in {
        "keys", "login", "register", "auth", "dashboard", "legal", "forgot-password",
    } or any(part in {".", ".."} for part in path.split("/")):
        raise ModelServiceError(
            "这是网页或服务根地址。请填写华龙 API 示例中用于聊天生成的完整 POST 地址。",
            category="configuration",
        )
    if parsed.path.rstrip("/") == "/v1":
        return value.rstrip("/") + "/chat/completions"
    return value


def validate_configuration(api_key: str, endpoint: str, model: str, *, allow_partial: bool = False) -> tuple[str, str, str]:
    key, endpoint, model = api_key.strip(), endpoint.strip(), model.strip()
    if not key or len(key) > 4096 or not key.isascii() or any(char.isspace() or ord(char) < 33 or ord(char) == 127 for char in key):
        raise ModelServiceError("请填写有效的华龙 API Key，不能包含空格或换行。", category="configuration")
    if endpoint:
        endpoint = validate_endpoint(endpoint)
    elif not allow_partial:
        raise ModelServiceError("尚未填写华龙聊天请求完整地址，请从官方调用示例复制。", category="configuration")
    if len(model) > 256 or any(ord(char) < 32 or ord(char) == 127 for char in model):
        raise ModelServiceError("模型 ID 格式无效，请按华龙示例填写。", category="configuration")
    if not model and not allow_partial:
        raise ModelServiceError("尚未填写模型 ID，请从华龙模型列表或调用示例复制。", category="configuration")
    return key, endpoint, model


def configuration_signature(api_key: str, endpoint: str, model: str) -> str:
    """Track which exact configuration succeeded without keeping another key copy."""
    text = json.dumps([PROVIDER_ID, api_key, endpoint, model], ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never follow a redirect carrying a user's Authorization header.
        return None


def _read_response(response) -> bytes:
    raw = response.read(MAX_RESPONSE_BYTES + 1)
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ModelServiceError("模型响应过大，请减少输出长度。", category="response")
    return raw


def _error_detail(raw: bytes, api_key: str) -> str:
    """Show bounded, credential-redacted API diagnostics, never a raw HTML page."""
    try:
        result = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        text = raw.lstrip().lower()
        if text.startswith((b"<!doctype html", b"<html")):
            return "返回的是网页响应，可能被站点访问规则拦截，或请求地址并非模型 API。"
        return "平台没有提供可读取的 JSON 错误说明。"
    if not isinstance(result, dict):
        return ""
    error = result.get("error")
    fields = []
    if isinstance(error, dict):
        fields.extend(error.get(name) for name in ("code", "type", "message"))
    elif isinstance(error, str):
        fields.append(error)
    fields.extend(result.get(name) for name in ("code", "message", "detail") if isinstance(result.get(name), str))
    parts = []
    for field in fields:
        if not isinstance(field, str) or not field.strip():
            continue
        field = field.replace(api_key, "[密钥已隐藏]")
        field = re.sub(r"(?i)bearer\s+[^\s,;\"'<>]+", "Bearer [已隐藏]", field)
        field = re.sub(r"(?i)\b(?:sk|sess)-[a-z0-9_-]+", "[密钥已隐藏]", field)
        field = re.sub(r"https?://[^\s<>\"']+", "[地址已隐藏]", field)
        field = " ".join(field.split())
        if field not in parts:
            parts.append(field)
    return " · ".join(parts)[:320]


def _http_error(status: int, detail: str = "") -> ModelServiceError:
    hints = {
        400: ("请求参数被拒绝，请核对模型 ID、协议和输出长度。", "request"),
        401: ("华龙密钥无效或已失效。", "auth"),
        402: ("平台提示余额或计费问题，请到华龙后台核对。", "billing"),
        403: ("平台拒绝了请求，尚不能据此确定是密钥权限、模型权限、接口地址还是访问规则限制。", "permission"),
        404: ("未找到请求端点或模型，请核对官方完整请求地址和模型 ID。", "request"),
        408: ("平台请求超时，请先核对调用记录，避免重复计费。", "network"),
        429: ("平台限流或额度不足，请核对华龙后台后再操作。", "rate_or_quota"),
    }
    if 300 <= status < 400:
        message, category = "请求发生重定向，已停止发送密钥。请使用官方直接调用地址。", "redirect"
    else:
        message, category = hints.get(status, ("平台服务暂不可用，请稍后核对调用记录。", "service"))
    if detail:
        message += " 平台说明（已脱敏）「" + detail + "」"
    return ModelServiceError(f"华龙 AI 请求失败（HTTP {status}）。{message}", status=status, category=category)


def chat_completion(*, api_key: str, endpoint: str, model: str, prompt: str,
                    system: str | None = None, max_tokens: int = 900) -> str:
    """Send one explicitly requested chat call. No automatic retries or discovery."""
    api_key, endpoint, model = validate_configuration(api_key, endpoint, model)
    if not isinstance(max_tokens, int) or isinstance(max_tokens, bool) or max_tokens <= 0:
        raise ModelServiceError("输出长度必须为正整数。", category="configuration")
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": prompt})
    request = Request(
        endpoint,
        data=json.dumps({"model": model, "messages": messages, "max_tokens": max_tokens, "stream": False}, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json", "Accept": "application/json", "User-Agent": "ResearchTrace/1.0"},
        method="POST",
    )
    try:
        with build_opener(_NoRedirect()).open(request, timeout=TIMEOUT_SECONDS) as response:
            if not 200 <= response.status < 300:
                raise _http_error(response.status)
            raw = _read_response(response)
    except HTTPError as exc:
        status = exc.code
        detail = ""
        try:
            detail = _error_detail(exc.read(16384), api_key)
        except (OSError, HTTPException):
            pass
        finally:
            exc.close()
        raise _http_error(status, detail) from None
    except (URLError, TimeoutError, OSError, HTTPException):
        raise ModelServiceError(
            "无法获得完整的模型响应。请检查网络及华龙调用记录，确认请求状态后再重试，避免重复计费。",
            category="network",
        ) from None
    try:
        result = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise ModelServiceError("平台没有返回有效 JSON，请核对 API 协议和请求地址。", category="response") from None
    if not isinstance(result, dict):
        raise ModelServiceError("平台响应格式不符合 Chat Completions，请核对官方示例。", category="response")
    choices = result.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ModelServiceError("平台响应没有可用的回答，请核对模型与协议。", category="response")
    choice = choices[0]
    if choice.get("finish_reason") == "length":
        raise ModelServiceError("模型回答被输出长度限制截断。本次调用可能已计费，请调整任务范围或输出长度后再试。", category="output_limit")
    message = choice.get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "\n".join(
            part["text"] for part in content
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
        )
    if not isinstance(content, str) or not content.strip():
        raise ModelServiceError("模型返回了空回答，本次调用可能已计费，请先检查平台调用记录。", category="empty")
    # Avoid exposing an accidentally echoed credential in the application UI.
    return content.strip().replace(api_key, "[密钥已隐藏]")
