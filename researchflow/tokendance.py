"""TokenDance OAuth, model discovery, attribution, and chat transport."""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

APP_URL = "https://tokendance.space/apps/01MA41M0AJEG4RK5G55Z5V0NPJ"
APP_NAME = "研迹 ResearchFlow"
GATEWAY_BASE = "https://tokendance.space/gateway/v1"
AUTH_URL = "https://tokendance.space/auth"
KEY_EXCHANGE_URL = "https://tokendance.space/portal/api/v1/auth/keys"
MODELS_URL = f"{GATEWAY_BASE}/models"
TIMEOUT_SECONDS = 30


@dataclass
class TokenDanceError(Exception):
    message: str
    status: int | None = None
    recovery_action: str | None = None

    def __str__(self) -> str:
        return self.message


def create_pkce_pair() -> tuple[str, str]:
    """Return a fresh RFC 7636 S256 verifier and challenge."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return verifier, challenge


def build_authorization_url(challenge: str) -> str:
    """Build the documented no-callback OAuth URL for a local Streamlit app."""
    query = urlencode(
        {
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "app_url": APP_URL,
            "key_name": APP_NAME,
            # A one-fen total cap limits accidental model spend during setup.
            "limit": "0.01",
            "quota_period": "total",
            "expiration": "7-days",
        }
    )
    return f"{AUTH_URL}?{query}"


def _request_json(
    url: str,
    *,
    method: str = "GET",
    payload: dict | None = None,
    api_key: str | None = None,
) -> tuple[dict, object]:
    headers = {"Accept": "application/json"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode("utf-8")
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if method == "POST" and url.startswith(GATEWAY_BASE):
        headers["X-App-URL"] = APP_URL

    request = Request(url, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            raw = response.read()
            response_headers = response.headers
            status = response.status
    except HTTPError as exc:
        raw = exc.read()
        response_headers = exc.headers
        status = exc.code
    except (URLError, TimeoutError, OSError) as exc:
        raise TokenDanceError(
            "无法连接 TokenDance。请检查网络后再试；为避免重复计费，网络结果不明时不要立即重发。"
        ) from exc

    try:
        result = json.loads(raw.decode("utf-8")) if raw else {}
    except (UnicodeDecodeError, json.JSONDecodeError):
        result = {"message": raw.decode("utf-8", errors="replace")[:1000]}

    if status < 200 or status >= 300:
        recovery = response_headers.get("TokenDance-Recovery-Action")
        detail = result.get("error", result.get("message", "")) if isinstance(result, dict) else ""
        if isinstance(detail, dict):
            detail = detail.get("message", detail.get("code", ""))
        raise TokenDanceError(
            f"TokenDance 请求失败（HTTP {status}）" + (f"：{detail}" if detail else "。"),
            status=status,
            recovery_action=recovery,
        )
    if not isinstance(result, dict):
        raise TokenDanceError("TokenDance 返回了无法识别的数据格式。", status=status)
    return result, response_headers


def exchange_authorization_code(code: str, verifier: str) -> str:
    result, _ = _request_json(
        KEY_EXCHANGE_URL,
        method="POST",
        payload={
            "code": code.strip(),
            "code_verifier": verifier,
            "code_challenge_method": "S256",
        },
    )
    key = result.get("key")
    if not isinstance(key, str) or not key:
        raise TokenDanceError("授权完成，但平台响应中没有 API Key；请重新授权。")
    return key


def list_chat_models() -> list[dict[str, str]]:
    result, _ = _request_json(MODELS_URL)
    entries = result.get("data")
    if not isinstance(entries, list):
        raise TokenDanceError("模型目录格式异常，请稍后重新读取。")
    models = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        protocols = item.get("supported_protocols")
        if not isinstance(protocols, list) or "openai:chat-completions" not in protocols:
            continue
        model_id = item.get("id")
        if isinstance(model_id, str) and model_id:
            models.append(
                {"id": model_id, "name": str(item.get("name") or model_id)}
            )
    if not models:
        raise TokenDanceError("目录中暂未找到兼容的对话模型，请稍后重新读取。")
    return sorted(models, key=lambda model: model["id"].casefold())


def chat_completion(api_key: str, model: str, prompt: str, max_tokens: int = 160) -> str:
    result, _ = _request_json(
        f"{GATEWAY_BASE}/chat/completions",
        method="POST",
        api_key=api_key,
        payload={
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": max_tokens,
            "temperature": 0.2,
        },
    )
    choices = result.get("choices", [])
    if not choices:
        raise TokenDanceError("模型请求成功，但返回内容为空。")
    message = choices[0].get("message", {})
    content = message.get("content", "") if isinstance(message, dict) else ""
    if not isinstance(content, str) or not content.strip():
        raise TokenDanceError("模型请求成功，但没有返回可显示的文字。")
    return content.strip()


def recovery_guidance(action: str | None) -> str | None:
    messages = {
        "top_up_balance": "账户余额不足。请在 TokenDance 账户充值后，再由你主动重试；当前密钥仍有效。",
        "reauthorize_api_key": "密钥无效、已禁用、已过期或总额度用完。请重新授权创建新密钥。",
        "api_key_quota": "密钥的周期额度已用完。请等待额度重置，或重新授权设置额度。",
    }
    return messages.get(action)
