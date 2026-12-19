"""首页：科研概况、最近文献、分析报告与科研记录。"""
from __future__ import annotations

from datetime import datetime
from html import escape

from .. import db
from . import outputs


def _go_to(st, page: str) -> None:
    st.session_state["main_navigation"] = page
    st.session_state.pop("reading_paper_id", None)


def _open_paper(st, paper_id: int) -> None:
    st.session_state["reading_paper_id"] = paper_id
    st.session_state.pop("reader_page", None)


def _date(value: str) -> str:
    try:
        return datetime.fromisoformat(value).astimezone().strftime("%Y-%m-%d")
    except (TypeError, ValueError):
        return "日期未记录"


def _stats(st, projects: list[dict], papers: list[dict], queue: list[dict]) -> None:
    items = (
        ("科研项目", len(projects), "本机研究项目"),
        ("已收录文献", len(papers), "已整理到资源库"),
        ("待阅读", sum(p.get("status") == "待阅读" for p in papers), "按文献阅读状态统计"),
        ("待对比", len(queue), "等待跨文献分析"),
    )
    cards = "".join(
        f"<div class='rf-home-stat'><div class='rf-home-stat-label'>{label}</div>"
        f"<div class='rf-home-stat-value'>{value}</div>"
        f"<div class='rf-home-muted'>{detail}</div></div>"
        for label, value, detail in items
    )
    st.markdown(f"<div class='rf-home-stats'>{cards}</div>", unsafe_allow_html=True)


def _recent_papers(st, papers: list[dict], projects: list[dict]) -> None:
    project_names = {p["id"]: p["name"] for p in projects}
    with st.container(border=True, key="home_recent_papers"):
        st.subheader("最近文献")
        st.caption("按最近更新排列，直接打开文献继续阅读。")
        if not papers:
            st.info("资源库还是空的。导入 PDF 或收藏检索结果后，在这里继续阅读。")
        for index, paper in enumerate(papers[:4]):
            if index:
                st.divider()
            title = escape(str(paper.get("title") or "未提供标题"), quote=True)
            text, action = st.columns([5, 1], vertical_alignment="center")
            with text:
                st.markdown(
                    f"<div class='rf-home-paper-title' title='{title}'>{title}</div>",
                    unsafe_allow_html=True,
                )
                meta = [
                    project_names.get(paper.get("project_id"), "未记录项目"),
                    str(paper.get("year") or "年份未提供"),
                    paper.get("status") or "阅读状态未记录",
                ]
                st.caption(" · ".join(meta))
            with action:
                st.button(
                    "打开",
                    key=f"home_read_{paper['id']}",
                    on_click=_open_paper,
                    args=(st, paper["id"]),
                    help="打开文献阅读页，不会自动调用模型",
                    width="stretch",
                )
        st.button(
            "查看全部文献 →", key="home_all_papers",
            on_click=_go_to, args=(st, "我的资源库"), width="stretch",
        )


def _projects(st, projects: list[dict]) -> None:
    with st.container(border=True, key="home_projects"):
        st.subheader("科研项目")
        if not projects:
            st.caption("在资源库创建项目，把同一研究方向的文献放在一起。")
        for project in projects[:3]:
            name = escape(str(project.get("name") or "未命名项目"))
            field = escape(str(project.get("field") or "研究方向未填写"))
            count = int(project.get("paper_count") or 0)
            st.markdown(
                "<div class='rf-home-project'>"
                f"<div><div class='rf-home-paper-title'>{name}</div>"
                f"<div class='rf-home-muted'>{field}</div></div>"
                f"<span class='rf-home-pill'>{count} 篇文献</span></div>",
                unsafe_allow_html=True,
            )
        st.button(
            "管理科研项目 →", key="home_projects_open",
            on_click=_go_to, args=(st, "我的资源库"), width="stretch",
        )


def _queue(st, queue: list[dict]) -> None:
    with st.container(border=True, key="home_compare_queue"):
        st.subheader("待对比文献")
        st.caption(f"已加入 {len(queue)} 篇 · 单次分析最多 5 篇")
        if not queue:
            st.caption("从「文献发现」加入真实候选，逐篇比较研究方法、结果和原文证据。")
        for index, paper in enumerate(queue[:3], 1):
            title = escape(str(paper.get("title") or "未提供标题"), quote=True)
            st.markdown(
                "<div class='rf-home-queue-item'>"
                f"<span class='rf-home-index'>{index:02d}</span>"
                f"<span class='rf-home-paper-title' title='{title}'>{title}</span></div>",
                unsafe_allow_html=True,
            )
        if len(queue) > 3:
            st.caption(f"还有 {len(queue) - 3} 篇，可在文献分析页查看。")
        st.button(
            "查看待对比文献 →", key="home_queue_open",
            on_click=_go_to, args=(st, "文献分析"), width="stretch",
        )


def _tasks(st) -> None:
    with st.container(border=True, key="home_recent_tasks"):
        st.subheader("最近任务")
        tasks = db.list_tasks(4)
        if not tasks:
            st.caption("暂时没有任务记录。后续科研操作的记录会显示在这里。")
        for task in tasks:
            content = escape(str(task.get("content") or "未记录任务内容"))
            status = escape(str(task.get("status") or "已记录"))
            created = _date(task.get("created_at", ""))
            st.markdown(
                "<div class='rf-home-task'>"
                f"<div class='rf-home-task-text'>{content}</div>"
                f"<div class='rf-home-task-meta'><span class='rf-home-pill'>{status}</span>"
                f"<span class='rf-home-muted'>{created}</span></div></div>",
                unsafe_allow_html=True,
            )


def render(st) -> None:
    projects, papers, queue = db.list_projects(), db.list_papers(), db.list_compare()
    today = datetime.now().strftime("%Y 年 %m 月 %d 日")
    st.markdown(
        "<div class='rf-home-hero'><div>"
        "<div class='rf-home-eyebrow'>研迹ResearchTrace</div>"
        "<h1>首页</h1></div>"
        f"<div class='rf-home-hero-aside'><div>{today}</div></div></div>",
        unsafe_allow_html=True,
    )
    _stats(st, projects, papers, queue)

    discover, library, analysis = st.columns(3)
    for column, label, page, key in (
        (discover, "发现新文献 →", "文献发现", "home_discovery"),
        (library, "管理资源库 →", "我的资源库", "home_library"),
        (analysis, "多文献分析 →", "文献分析", "home_analysis"),
    ):
        with column:
            st.button(label, key=key, on_click=_go_to, args=(st, page), width="stretch")

    with st.container(key="home_content"):
        main, aside = st.columns([1.6, 1], gap="large")
        with main:
            _recent_papers(st, papers, projects)
            _projects(st, projects)
        with aside:
            outputs.render(st)
            _queue(st, queue)
        _tasks(st)
