"""Access protection for the shared cloud demonstration."""
from __future__ import annotations

import hashlib
import hmac
import os

_GRANT_KEY = "researchflow_cloud_access"
_INPUT_KEY = "researchflow_access_input"
_ERROR_KEY = "researchflow_access_error"
_SESSION_SALT = os.urandom(32)


def is_cloud_mode() -> bool:
    return os.name != "nt" or os.getenv("RESEARCHFLOW_CLOUD") == "1"


def _password_signature(password: str) -> str:
    return hmac.new(_SESSION_SALT, password.encode("utf-8"), hashlib.sha256).hexdigest()


def is_authorized(state) -> bool:
    password = os.getenv("RESEARCHFLOW_ACCESS_PASSWORD", "")
    grant = state.get(_GRANT_KEY)
    return bool(password.strip() and isinstance(grant, str)
                and hmac.compare_digest(grant, _password_signature(password)))


def _submit_password(st) -> None:
    state = st.session_state
    entered = state.pop(_INPUT_KEY, "")
    password = os.getenv("RESEARCHFLOW_ACCESS_PASSWORD", "")
    if (password.strip() and isinstance(entered, str)
            and hmac.compare_digest(entered.encode("utf-8"), password.encode("utf-8"))):
        state[_GRANT_KEY] = _password_signature(password)
        state.pop(_ERROR_KEY, None)
    else:
        state.pop(_GRANT_KEY, None)
        state[_ERROR_KEY] = True


def require_access(st) -> None:
    """Stop before data initialization or model loading until access is granted."""
    if not is_cloud_mode():
        return
    if is_authorized(st.session_state):
        return
    if st.session_state.get(_GRANT_KEY):
        st.session_state.clear()

    st.markdown("## 研迹ResearchTrace")
    if not os.getenv("RESEARCHFLOW_ACCESS_PASSWORD", "").strip():
        st.warning("演示空间尚未设置访问口令。请由管理员在魔搭环境变量中配置 RESEARCHFLOW_ACCESS_PASSWORD 后重启空间。")
        st.stop()

    st.caption("输入访问口令后进入共享演示空间。通过验证的访客共用文献和记录，请勿上传敏感资料。")
    with st.form("researchflow_access_form", clear_on_submit=True):
        st.text_input("访问口令", type="password", key=_INPUT_KEY)
        st.form_submit_button("进入研迹", on_click=_submit_password, args=(st,), type="primary")
    if st.session_state.get(_ERROR_KEY):
        st.error("访问口令不正确。")
    st.stop()
