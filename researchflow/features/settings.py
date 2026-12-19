"""模型设置：直接填写华龙密钥，按需记住本机。"""
from __future__ import annotations

from datetime import datetime

import streamlit as st

from .. import __version__, db, local_auth, model_interface
from ..config import APP_NAME, APP_TAGLINE, DATA_DIR, DB_PATH
from ..hualong import DEFAULT_BASE_URL, DEFAULT_MODEL, KEYS_URL, ModelServiceError
from ..ui import section_header


def render(st) -> None:
    section_header("系统设置", "模型配置与本地数据")
    path = local_auth.location(st)
    local_auth.restore(path, st.session_state)
    if st.session_state.pop("hualong_reset_form", False):
        for field in ("hl_key_input", "hl_endpoint_input", "hl_model_input"):
            st.session_state.pop(field, None)
    key, endpoint, model = local_auth.configuration(st.session_state)

    with st.container(border=True):
        st.markdown("### 华龙 AI")
        st.caption("直接保存 API Key，无需授权码。配置应用到当前会话后，可选择加密记住本机。")
        st.link_button("打开华龙密钥管理", KEYS_URL)
        st.info(
            "使用你指定的华龙 AI 与 gpt-6.3-astra。"
            "基础地址 /v1 会自动补齐 /chat/completions，使用 OpenAI 兼容协议。"
            "应用配置不会发送模型请求。"
        )
        with st.form("hualong_config_form", clear_on_submit=True):
            typed_key = st.text_input(
                "华龙 API Key", type="password", key="hl_key_input",
                placeholder="已保存密钥，留空沿用" if key else "在此粘贴 API Key，不要发送到聊天",
                autocomplete="off",
            )
            typed_endpoint = st.text_input(
                "聊天请求完整地址", value=endpoint or DEFAULT_BASE_URL, key="hl_endpoint_input",
                placeholder=DEFAULT_BASE_URL,
            )
            typed_model = st.text_input(
                "模型 ID", value=model or DEFAULT_MODEL, key="hl_model_input",
                placeholder=DEFAULT_MODEL,
            )
            submitted = st.form_submit_button("应用配置", type="primary")
        if submitted:
            try:
                local_auth.apply_configuration(
                    st.session_state, typed_key.strip() or key, typed_endpoint, typed_model,
                )
                st.session_state["hualong_reset_form"] = True
                st.session_state["hualong_settings_flash"] = "配置已保存到当前会话；此操作没有发送网络请求。"
                st.rerun()
            except ModelServiceError as exc:
                st.error(str(exc))

        message = st.session_state.pop("hualong_settings_flash", None)
        if message:
            st.success(message)
        if not key:
            st.caption("尚未保存华龙密钥。普通文献搜索、PDF 阅读、笔记和手动批注仍可使用。")
        elif local_auth.is_verified(st.session_state):
            st.success("本会话最近一次模型调用成功。")
            st.caption(f"验证时间 {st.session_state.get('hualong_verified_at', '')}")
        elif local_auth.is_configured(st.session_state):
            st.info("配置完整，尚未完成真实调用验证。")
        else:
            st.info("密钥已保存，还需补全官方聊天请求地址和模型 ID。")
        if st.session_state.get("hualong_last_error"):
            st.warning(st.session_state["hualong_last_error"])
        if model:
            st.caption(f"当前模型 {model}")

        if key:
            st.markdown("#### 本机记忆")
            if path:
                st.caption(
                    "仅在你自己的 Windows 电脑启用。使用当前 Windows 账户加密保存密钥、请求地址和模型，"
                    "刷新网页或重启后可恢复。同一 Windows 用户的其他本机浏览器也能使用这份配置。"
                )
                label = "更新本机加密配置" if st.session_state.get("hualong_local_version") else "记住此电脑（加密保存）"
                if st.button(label, key="hualong_remember"):
                    try:
                        local_auth.save(path, st.session_state)
                        st.session_state.pop("hualong_paused", None)
                        st.session_state["hualong_settings_flash"] = "华龙配置已加密保存在本机。"
                        st.rerun()
                    except (OSError, ModelServiceError):
                        st.error("本机加密保存失败，当前会话配置仍可使用。")
            else:
                st.caption("当前环境仅保存当前会话。Windows 本机回环访问可启用加密记忆。")
            if st.button("清除当前会话配置", key="hualong_clear_session"):
                local_auth.clear(st.session_state)
                st.rerun()

        if path and path.is_file():
            if not key and st.button("恢复本机华龙配置", key="hualong_restore_local"):
                st.session_state.pop("hualong_paused", None)
                local_auth.restore(path, st.session_state)
                st.rerun()
            st.caption("忘记本机配置只删除本机密文；如需撤销密钥，请在华龙后台操作。")
            if st.button("忘记本机华龙配置并退出", key="hualong_forget_local"):
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    st.error("无法删除本机保存的配置，请检查文件权限。")
                else:
                    local_auth.clear(st.session_state)
                    st.rerun()

        st.markdown("#### 连接测试")
        st.caption(
            "仅在点击下方按钮后发送一次短文本请求，按华龙账户规则计费。"
            "本应用不提供额度或价格保证，请在华龙后台设置消费限额。"
        )
        if st.button(
            "发送一次短文本测试（可能计费）", key="hualong_test_call",
            disabled=not local_auth.is_configured(st.session_state),
        ):
            try:
                with st.spinner("正在请求华龙 AI…"):
                    answer = model_interface._call("请只回复：研迹连接成功。", max_tokens=128)
                st.success("华龙 AI 已返回模型回答。")
                st.text(answer)
                st.caption(datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
            except ModelServiceError as exc:
                st.error(str(exc))

    with st.expander("应用信息与本地数据"):
        st.write(f"{APP_NAME} · {__version__}")
        st.caption(APP_TAGLINE)
        st.caption(f"项目 {len(db.list_projects())} 个 · 文献 {len(db.list_papers())} 篇")
        st.text(f"数据目录 {DATA_DIR}\n数据库 {DB_PATH}")
        st.caption(
            "文献、批注和笔记保存在本机；AI 精读、问答、选区解释等功能会将所需文段发送给你配置的华龙服务。"
            "普通检索使用 OpenAlex/Crossref。"
        )
