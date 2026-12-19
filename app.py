"""研迹ResearchTrace —— Streamlit 主入口。

左侧固定导航 + 科研概况与成果首页 + 模块化功能页面。
运行：streamlit run app.py
"""
from __future__ import annotations

import base64

import streamlit as st

from researchflow import cloud_access, db, local_auth
from researchflow.config import APP_NAME, BASE_DIR, ensure_dirs
from researchflow.features import (
    analysis,
    discovery,
    home,
    library,
    reader,
)

STYLE = """
<style>
  :root {
    --rf-font: Arial, "DengXian", "等线", sans-serif;
    --rf-text: 15px;
    --rf-section: 18px;
    --rf-title: 28px;
    --rf-ink: #293E52;
    --rf-copy: #3B4E60;
    --rf-muted: #687C8E;
    --rf-accent: #557A9D;
    --rf-accent-dark: #3E5F7F;
    --rf-line: #D6E0E9;
    --rf-surface: #EDF2F7;
    --rf-card: #FFFFFF;
    --rf-focus: rgba(85, 122, 157, .20);
  }
  .stApp { background: #F3F6F9; color: var(--rf-copy); }
  [data-testid="stHeader"] { background: rgba(243, 246, 249, .96); }
  [data-testid="stSidebar"] { background: #CEDCE9; border-right: 1px solid var(--rf-line); }
  [data-testid="stSidebarContent"] { padding: 1.15rem .9rem; }
  .rf-brand { display:flex; align-items:center; gap:.75rem; padding:.35rem .2rem .7rem; }
  .rf-brand-mark { display:block; flex:0 0 2.6rem; width:2.6rem; height:2.6rem; border-radius:11px; object-fit:contain; box-shadow:0 4px 12px rgba(68,96,124,.12); }
  .rf-brand-name { color:var(--rf-ink); font-size:var(--rf-section); font-weight:730; letter-spacing:-.025em; }
  .rf-nav-label { color:#5E7388; font-size:var(--rf-text); font-weight:730; letter-spacing:.14em; padding:.15rem .7rem .45rem; }
  .rf-page-head { margin:0 0 1.35rem; padding:0 0 1rem; border-bottom:1px solid var(--rf-line); }
  .rf-page-eyebrow { color:var(--rf-accent); font-size:var(--rf-text); font-weight:740; letter-spacing:.16em; text-transform:uppercase; margin-bottom:.45rem; }
  .rf-page-title { color:var(--rf-ink); font-size:var(--rf-title); font-weight:760; line-height:1.12; letter-spacing:-.04em; }
  .rf-page-subtitle { color:var(--rf-muted); font-size:var(--rf-text); line-height:1.55; margin-top:.55rem; }
  .rf-kbd { display:inline-block; padding:.12rem .38rem; border:1px solid #CBD8E0; border-bottom-width:2px; border-radius:5px; background:white; color:#42566A; font:600 var(--rf-text) var(--rf-font); }
  [data-testid="stSidebar"] [role="radiogroup"] label { position:relative; }
  [data-testid="stSidebar"] [role="radiogroup"] input[type="radio"] { appearance:none; width:0; height:0; opacity:0; margin:0; position:absolute; }
  [data-testid="stSidebar"] label[data-testid="stRadioOption"] > div > div:first-child { display:none; }
  [data-testid="stSidebar"] [role="radiogroup"] label {
    min-height: 2.7rem; padding: .3rem .75rem; border-radius: 10px;
    color: var(--rf-copy); font-size:var(--rf-text); transition: background .16s ease, color .16s ease;
  }
  [data-testid="stSidebar"] [role="radiogroup"] label:hover { background: #BFCEE0; }
  [data-testid="stSidebar"] [role="radiogroup"] label:has(input:checked) {
    background: #ADC3D8; color: var(--rf-ink); font-weight: 650;
    box-shadow: inset 3px 0 0 var(--rf-accent);
  }
  [data-testid="stMainBlockContainer"] { max-width: 1480px; padding: 5rem clamp(1.1rem, 3vw, 3rem) 4rem; }
  h1, h2, h3, h4 { color: var(--rf-ink); letter-spacing: -.018em; }
  h1 { font-size:var(--rf-title) !important; font-weight: 740 !important; }
  h2 { font-size:var(--rf-section) !important; font-weight: 700 !important; }
  h3 { font-size:var(--rf-section) !important; font-weight: 680 !important; }
  p, li, label, [data-testid="stMarkdownContainer"] { color: var(--rf-copy); }
  [data-testid="stCaptionContainer"] p { color: var(--rf-muted); }
  [data-testid="stTextInput"] input, [data-testid="stTextArea"] textarea,
  [data-testid="stSelectbox"] [data-baseweb="select"] > div,
  [data-testid="stNumberInput"] input {
    border: 1px solid #CBD8E0; border-radius: 10px; background: var(--rf-card);
    color: var(--rf-copy); transition: border-color .16s ease, box-shadow .16s ease;
  }
  [data-testid="stTextInput"] input:focus, [data-testid="stTextArea"] textarea:focus,
  [data-testid="stNumberInput"] input:focus {
    border-color: var(--rf-accent); box-shadow: 0 0 0 3px var(--rf-focus);
  }
  [data-testid="stButton"] button, [data-testid="stFormSubmitButton"] button,
  [data-testid="stLinkButton"] a, [data-testid="stDownloadButton"] button {
    border-radius: 10px; font-weight: 620; min-height: 2.6rem;
    transition: transform .14s ease, box-shadow .14s ease, background .14s ease;
  }
  [data-testid="stButton"] button[data-testid="stBaseButton-primary"],
  [data-testid="stFormSubmitButton"] button[data-testid="stBaseButton-primaryFormSubmit"],
  [data-testid="stDownloadButton"] button[data-testid="stBaseButton-primary"] {
    background: var(--rf-accent) !important; border: 1px solid var(--rf-accent) !important;
    color: #ffffff !important;
  }
  [data-testid="stButton"] button[data-testid="stBaseButton-primary"] *,
  [data-testid="stFormSubmitButton"] button[data-testid="stBaseButton-primaryFormSubmit"] *,
  [data-testid="stDownloadButton"] button[data-testid="stBaseButton-primary"] * { color:#ffffff !important; }
  [data-testid="stButton"] button[data-testid="stBaseButton-primary"]:hover,
  [data-testid="stFormSubmitButton"] button[data-testid="stBaseButton-primaryFormSubmit"]:hover,
  [data-testid="stDownloadButton"] button[data-testid="stBaseButton-primary"]:hover {
    background: var(--rf-accent-dark) !important; border-color: var(--rf-accent-dark) !important;
    transform: translateY(-1px); box-shadow: 0 5px 14px rgba(68, 96, 124, .16);
  }
  [data-testid="stTextInput"] input::placeholder,
  [data-testid="stTextArea"] textarea::placeholder { color:#708294 !important; opacity:1 !important; }
  [data-testid="stButton"] button[kind="secondary"]:hover,
  [data-testid="stDownloadButton"] button[kind="secondary"]:hover { border-color: var(--rf-accent); color: var(--rf-accent-dark); }
  [data-testid="stVerticalBlockBorderWrapper"] > div { border-color: var(--rf-line) !important; border-radius: 14px !important; }
  [data-testid="stExpander"] { border: 1px solid var(--rf-line); border-radius: 12px; background: white; }
  [data-testid="stAlert"] { border-radius: 12px; border-width: 1px; }
  [data-testid="stTabs"] [role="tablist"] { gap: .35rem; border-bottom: 1px solid var(--rf-line); }
  [data-testid="stTabs"] button[role="tab"] { color: var(--rf-muted); font-weight: 600; }
  [data-testid="stTabs"] button[role="tab"][aria-selected="true"] { color: var(--rf-accent-dark); }
  hr { border-color: var(--rf-line); }
  ::selection { background: #C9DBEC; color: #243F59; }
  @media (max-width: 900px) {
    [data-testid="stMainBlockContainer"] { padding: 5rem .95rem 3rem; }
  }
  .desk { background:#E4EDF5; border:1px solid #CFDDE9; border-radius:16px; padding:1.8rem 2rem; margin-bottom:1.25rem; }
  .desk h1 { color:#293E52!important; margin:.35rem 0; }
  [data-testid="stMetric"] { background:white; border:1px solid #D6E0E9; border-radius:12px; padding:1rem 1.15rem; }
  [data-testid="stMetricValue"] { color:#4E7292; font-variant-numeric:tabular-nums; }
  [data-testid="stForm"] { background:white; border:1px solid #D6E0E9!important; border-radius:14px; }
  [data-testid="stSidebar"] [role="radiogroup"] label { width:100%; }
  [data-testid="stSidebar"] [role="radiogroup"] label:has(input:checked) p { color:#223D57; font-weight:700; }
  [data-testid="stSidebar"] [data-testid="stCaptionContainer"] p { color:#526B82; }
  [data-testid="stAlert"] p { color:inherit; }
  html, body, .stApp { font-family:var(--rf-font)!important; font-size:var(--rf-text)!important; }
  .stApp :is(p, li, a, label, input, textarea, button, select, pre, code, kbd, small, table, th, td),
  .stApp :is(h1,h2,h3,h4,h5,h6),
  .rf-brand-name, .rf-page-title, .rf-page-eyebrow, .rf-nav-label,
  [data-testid="stCaptionContainer"], [data-testid="stText"], [data-testid="stMetricValue"],
  [data-baseweb="popover"] :is(div,li,span) {
    font-family:var(--rf-font)!important;
  }
  .stApp :is(p,li,label,input,textarea,button,select,pre,code,kbd,small,th,td),
  .stApp [data-testid="stCaptionContainer"] p,
  [data-baseweb="popover"] :is(div,li,span) { font-size:var(--rf-text)!important; }
  h1, .rf-page-title { font-size:var(--rf-title)!important; }
  h2, h3, h4, h5, h6, .rf-brand-name { font-size:var(--rf-section)!important; }
  [data-testid="stMarkdownContainer"] :is(h1,h2,h3,h4,h5,h6) :is(a,span,strong) { font:inherit!important; }
  [data-testid="stMetricValue"], [data-testid="stMetricValue"] > div { font-size:var(--rf-title)!important; line-height:1.25; }
  .rf-nav-label, .rf-page-eyebrow { letter-spacing:.07em; }
  .rf-home-hero { display:flex; justify-content:space-between; align-items:center; gap:1.5rem; padding:1.65rem 1.8rem; border:1px solid #CDDBE7; border-radius:16px; background:linear-gradient(110deg,#E2ECF5 0%,#EDF3F8 72%,#E7EFF6 100%); }
  .rf-home-eyebrow { color:var(--rf-accent); font-size:var(--rf-text); font-weight:600; letter-spacing:.02em; }
  .rf-home-hero h1 { margin:.35rem 0 .45rem; padding:0; line-height:1.3; }
  .rf-home-hero p { margin:0; color:var(--rf-muted); line-height:1.7; }
  .rf-home-hero-aside { display:flex; flex-direction:column; align-items:flex-end; gap:.7rem; flex-shrink:0; color:var(--rf-muted); font-size:var(--rf-text); }
  .rf-home-pill { display:inline-block; white-space:nowrap; color:#496985; background:#E7EFF6; border:1px solid #D1DFEA; border-radius:7px; padding:.2rem .55rem; font-size:var(--rf-text); }
  .rf-home-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:1rem; margin:.25rem 0; }
  .rf-home-stat { background:var(--rf-card); border:1px solid var(--rf-line); border-radius:13px; padding:1rem 1.1rem; }
  .rf-home-stat-label { color:var(--rf-copy); font-size:var(--rf-text); }
  .rf-home-stat-value { color:var(--rf-ink); font-size:var(--rf-title); font-weight:700; line-height:1.4; margin:.3rem 0; font-variant-numeric:tabular-nums; }
  .rf-home-muted { color:var(--rf-muted); font-size:var(--rf-text); line-height:1.6; overflow-wrap:anywhere; }
  .st-key-home_content { margin-top:.5rem; }
  :is(.st-key-home_recent_papers,.st-key-home_projects,.st-key-home_compare_queue,.st-key-home_latest_report,.st-key-home_recent_tasks) { background:var(--rf-card); border-radius:14px; }
  .st-key-home_content h3 { padding-top:0; line-height:1.5; }
  .st-key-home_content hr { margin:.65rem 0; }
  .rf-home-paper-title { color:var(--rf-ink); font-size:var(--rf-text); font-weight:600; line-height:1.6; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
  .rf-home-project { display:flex; justify-content:space-between; align-items:center; gap:.75rem; padding:.7rem 0; border-bottom:1px solid #EDF2F6; }
  .rf-home-project>div { min-width:0; }
  .rf-home-index { color:var(--rf-accent); font-size:var(--rf-text); font-weight:600; line-height:1.6; min-width:1.45rem; font-variant-numeric:tabular-nums; }
  .rf-home-queue-item,.rf-home-report-paper { display:flex; align-items:flex-start; gap:.5rem; padding:.45rem 0; }
  .rf-home-task { padding:.8rem 0; border-bottom:1px solid #EDF2F6; }
  .rf-home-task-text { color:var(--rf-copy); font-size:var(--rf-text); line-height:1.7; overflow-wrap:anywhere; }
  .rf-home-task-meta { display:flex; align-items:center; gap:.75rem; margin-top:.4rem; }
  @media (max-width: 760px) {
    .rf-home-hero { align-items:flex-start; flex-direction:column; padding:1.3rem; gap:1rem; }
    .rf-home-hero-aside { align-items:flex-start; flex-direction:row; flex-wrap:wrap; align-items:center; }
    .rf-home-stats { grid-template-columns:repeat(2,minmax(0,1fr)); gap:.65rem; }
    .rf-home-stat { padding:.8rem; }
    .st-key-home_content > [data-testid="stHorizontalBlock"] { flex-wrap:wrap; }
    .st-key-home_content > [data-testid="stHorizontalBlock"] > [data-testid="stColumn"] { width:100%; flex:1 1 100%; min-width:0; }
  }
</style>
"""

NAV_ITEMS = [
    ("首页", home.render),
    ("文献发现", discovery.render),
    ("我的资源库", library.render),
    ("文献分析", analysis.render),
]


def main() -> None:
    logo_path = BASE_DIR / "assets" / "researchtrace-logo.png"
    logo_bytes = logo_path.read_bytes() if logo_path.is_file() else b""
    logo_html = (
        f"<img class='rf-brand-mark' src='data:image/png;base64,{base64.b64encode(logo_bytes).decode('ascii')}' alt='RT'>"
        if logo_bytes else "<span class='rf-brand-mark'>RT</span>"
    )
    st.set_page_config(page_title=APP_NAME, page_icon=logo_bytes or None, layout="wide")
    st.html(STYLE)
    cloud_access.require_access(st)
    ensure_dirs()
    db.init_db()
    local_auth.initialize(st)

    # A selected passage can hand off to the discovery workspace across Streamlit reruns.
    pending_search = st.session_state.pop("discovery_pending_search", None)
    if pending_search:
        st.session_state["main_navigation"] = "文献发现"
        st.session_state["discovery_query_input"] = pending_search
        st.session_state["discovery_query"] = pending_search
        st.session_state["discovery_run_pending"] = pending_search
        st.session_state.pop("reading_paper_id", None)
        st.session_state.pop("reader_page", None)
        st.rerun()

    # 论文精读：从资源库点击“开始精读”后进入独立阅读页
    if st.session_state.get("reading_paper_id"):
        with st.container(key="workspace_reader"):
            reader.render(st)
        return

    if st.session_state.get('main_navigation') not in dict(NAV_ITEMS):
        st.session_state['main_navigation'] = '首页'
    with st.sidebar:
        st.markdown(
            f"<div class='rf-brand'>{logo_html}"
            f"<div class='rf-brand-name'>{APP_NAME}</div></div>",
            unsafe_allow_html=True,
        )
        st.divider()
        page = st.radio("导航", [label for label, _ in NAV_ITEMS], label_visibility="collapsed", key="main_navigation")
        st.divider()
        st.caption("Research Desk  ·  文献与证据工作区")

    renderer = dict(NAV_ITEMS)[page]
    with st.container(key=f"workspace_{renderer.__module__.rsplit('.', 1)[-1]}"):
        renderer(st)


if __name__ == "__main__":
    main()
