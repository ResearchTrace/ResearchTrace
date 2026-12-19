"""文献发现：真实联网检索、结果卡片、一键导入、批量操作、智能推荐。"""
from __future__ import annotations

from datetime import date, timedelta

import streamlit as st

from .. import db, journal_rankings, literature, model_interface
from ..config import UPLOAD_DIR
from ..ui import paper_card, section_header


def _keywords_from_query(query: str) -> list[str]:
    return [part.strip() for part in query.replace("，", " ").replace(",", " ").split() if part.strip()]


def _ensure_results() -> list[dict]:
    return st.session_state.get("discovery_results", [])


def _project_options() -> list[tuple[str, str]]:
    projects = db.list_projects()
    return [(p["name"], str(p["id"])) for p in projects]


def _render_search_bar() -> None:
    section_header("文献发现", "真实联网学术检索：OpenAlex 主源，Crossref 备用")
    return_reading = st.session_state.get("return_reading")
    if return_reading:
        if st.button("← 返回刚才阅读的论文", key="discovery_return_reader"):
            paper_id, page_number = return_reading
            st.session_state.pop("return_reading", None)
            st.session_state["reading_paper_id"] = paper_id
            st.session_state["reader_page"] = page_number
            st.rerun()
    st.markdown("#### 科研搜索")
    query = st.text_area(
        "输入关键词或自然语言科研需求",
        placeholder="例如：工业零部件表面缺陷检测，只有正常训练样本。也可直接输入英文关键词。",
        height=80,
        key="discovery_query_input",
    )
    st.caption("中文需求可用 AI 转为英文检索词，查询 OpenAlex / Crossref。AI 按钮会调用模型并计费，普通检索不调用模型。")
    _render_filters()
    col1, col2, col3 = st.columns([1, 1.5, 1])
    with col1:
        do_search = st.button("检索", type="primary", key="discovery_search_btn")
    with col2:
        ai_expand = st.button("中文搜英文（AI，计费）", key="discovery_ai_btn")
    with col3:
        if st.button("清空", type="secondary", key="discovery_clear_btn"):
            for key in (
                "discovery_results", "discovery_query", "discovery_expanded",
                "discovery_expanded_for", "discovery_expanded_query", "discovery_recommendations",
                "discovery_run_pending", "discovery_pending_search",
            ):
                st.session_state.pop(key, None)
            st.rerun()

    if do_search and query.strip():
        st.session_state.pop("discovery_run_pending", None)
        st.session_state.pop("discovery_pending_search", None)
        _run_search(query.strip(), keywords=_keywords_from_query(query))
    pending = st.session_state.pop("discovery_run_pending", None)
    st.session_state.pop("discovery_pending_search", None)
    if pending and not do_search:
        _run_search(pending.strip(), keywords=_keywords_from_query(pending))
        query = pending.strip()
    if ai_expand and query.strip():
        if not model_interface.is_model_configured():
            st.error(model_interface.status_message())
        else:
            with st.spinner("正在将需求整理为英文检索词…"):
                try:
                    expanded = model_interface.expand_keywords(query.strip())
                except model_interface.ModelServiceError as exc:
                    st.error(str(exc))
                    return
            en = expanded.get("en") or []
            if not en:
                st.warning("未取得有效的英文检索词，本次没有发起文献检索。你可以改写需求，或输入英文后使用普通检索。")
                return
            english_query = en[0]
            if _run_search(english_query, keywords=_keywords_from_query(english_query)):
                st.session_state["discovery_expanded"] = expanded
                st.session_state["discovery_expanded_for"] = query.strip()
                st.session_state["discovery_expanded_query"] = english_query


def _publication_window(period: str, today: date | None = None) -> tuple[str | None, str | None]:
    today = today or date.today()

    def years_ago(years: int) -> date:
        try:
            return today.replace(year=today.year - years)
        except ValueError:
            return today.replace(year=today.year - years, day=28)

    one, three, five = (years_ago(years) for years in (1, 3, 5))
    windows = {
        "一年以内": (one, today),
        "一到三年": (three, one - timedelta(days=1)),
        "三到五年": (five, three - timedelta(days=1)),
        "五年以上": (None, five - timedelta(days=1)),
    }
    start, end = windows.get(period, (None, None))
    return start.isoformat() if start else None, end.isoformat() if end else None


def _run_search(query: str, keywords: list[str]) -> bool:
    for key in ("discovery_query", "discovery_expanded", "discovery_expanded_for", "discovery_expanded_query", "discovery_recommendations"):
        st.session_state.pop(key, None)
    year_from, year_to = _publication_window(st.session_state.get("discovery_period", "不限"))
    sort = st.session_state.get("discovery_sort", "relevance")
    oa_only = st.session_state.get("discovery_oa_only", False)
    paper_type = st.session_state.get("discovery_paper_type", "全部类型")
    journal = (st.session_state.get("discovery_journal") or "").strip()
    rank_system = st.session_state.get("discovery_rank_system", "不限")
    rank_zone = st.session_state.get("discovery_rank_zone", "不限")
    rank_year = st.session_state.get("discovery_rank_year")
    ranking_rows = journal_rankings.records()
    filtered_rankings = [row for row in ranking_rows if row["system"] == rank_system and row["year"] == rank_year]
    if rank_system != "不限" and (rank_year is None or not filtered_rankings):
        st.warning("所选分区体系与年份暂无本机数据。请导入有权使用、带来源链接的分区表，或选择分区不限。")
        st.session_state.pop("discovery_results", None)
        return False
    with st.spinner("正在联网检索…"):
        try:
            items = literature.search(
                query, year_from=year_from, year_to=year_to, sort=sort, limit=25,
                paper_type=paper_type, journal=journal, open_access_only=oa_only,
            )
        except literature.LiteratureError as exc:
            st.error(str(exc))
            st.session_state.pop("discovery_results", None)
            return False
    accepted = []
    for item in items:
        item = dict(item)
        matches = journal_rankings.match(item, filtered_rankings if rank_system != "不限" else ranking_rows)
        item["journal_rankings"] = matches
        if rank_system != "不限":
            if not matches or rank_zone != "不限" and not any(str(row["zone"]) == rank_zone for row in matches):
                continue
        if oa_only and not item.get("is_open_access"):
            continue
        score, reason = literature.local_relevance(item, keywords)
        item["relevance"] = f"本地匹配 {score}"
        item["reason"] = reason
        accepted.append(item)
    st.session_state["discovery_results"] = accepted
    st.session_state["discovery_query"] = query
    st.session_state.pop("discovery_recommendations", None)
    if not accepted:
        st.info("当前条件未找到可展示的文献；不会使用模型生成虚构结果补齐。")
    else:
        st.success(f"检索到 {len(accepted)} 篇有学术数据源记录的文献。")
    return True


def _render_filters() -> None:
    st.markdown("#### 检索条件")
    cols = st.columns([1.3, 1.2, 1, 1])
    with cols[0]:
        st.selectbox("发表时间", ["不限", "一年以内", "一到三年", "三到五年", "五年以上"], key="discovery_period")
    with cols[1]:
        st.selectbox("论文类型", ["全部类型", "综述论文", "期刊论文", "会议论文", "预印本", "学位论文"], key="discovery_paper_type")
    with cols[2]:
        st.selectbox("排序", ["relevance", "published"],
                     format_func=lambda value: "相关性" if value == "relevance" else "发表时间", key="discovery_sort")
    with cols[3]:
        st.checkbox("仅开放全文", key="discovery_oa_only")
    rows = journal_rankings.records()
    common_journals = {
        "Nature", "Science", "Automatica", "IEEE Access",
        "IEEE Transactions on Pattern Analysis and Machine Intelligence",
        "IEEE Transactions on Robotics", "IEEE Transactions on Automatic Control",
        "IEEE Transactions on Industrial Informatics",
        "IEEE Transactions on Neural Networks and Learning Systems",
        "IEEE/CAA Journal of Automatica Sinica",
    }
    journals = ["不限"] + sorted(common_journals | {row["journal"] for row in rows})
    cols = st.columns([1.5, 1, 1, 1])
    with cols[0]:
        known = st.selectbox("期刊名称", journals + ["输入其他期刊"], key="discovery_journal_choice")
        if known == "输入其他期刊":
            journal = st.text_input("输入期刊名称", placeholder="例如：IEEE Transactions on Robotics", key="discovery_journal_text")
        else:
            journal = "" if known == "不限" else known
        st.session_state["discovery_journal"] = journal
    with cols[1]:
        system = st.selectbox("分区体系", ["不限", "中科院", "JCR", "SJR"], key="discovery_rank_system")
    with cols[2]:
        years = sorted({row["year"] for row in rows if row["system"] == system}, reverse=True)
        if years and st.session_state.get("discovery_rank_year") not in years:
            st.session_state["discovery_rank_year"] = years[0]
        elif not years:
            st.session_state.pop("discovery_rank_year", None)
        st.selectbox("分区年份", years, index=0 if years else None,
                     placeholder="暂无分区数据" if not years else None,
                     disabled=system == "不限", key="discovery_rank_year")
    with cols[3]:
        st.selectbox("期刊分区", ["不限", "1", "2", "3", "4"],
                     format_func=lambda value: value if value == "不限" else value + "区" if system == "中科院" else "Q" + value,
                     disabled=system == "不限", key="discovery_rank_zone")
    if system != "不限":
        st.caption("任一学科符合所选分区即纳入，同时展示全部匹配的学科分区。仅筛选本机分区表覆盖的期刊，无法保证检索穷尽。")
        if not years:
            st.warning("当前分区体系暂无数据，请导入合法分区表；不会按期刊名称或引用量猜测分区。")
    with st.expander("分区数据来源与导入"):
        st.caption("JCR Q1–Q4、中科院 1–4 区与 SJR Q1–Q4 分开处理。当前没有预置分区数据库，请只导入有权使用的 UTF-8 CSV。每条记录必须有年份、学科和来源链接。")
        st.download_button("下载分区表 CSV 表头", journal_rankings.CSV_HEADER.encode("utf-8-sig"), "journal-ranking-header.csv", "text/csv", key="ranking_csv_header")
        upload = st.file_uploader("导入期刊分区 CSV", type=["csv"], key="ranking_csv_upload")
        if st.button("导入分区数据", disabled=upload is None, key="ranking_import"):
            try:
                count = journal_rankings.import_csv(upload.getvalue())
                st.session_state["ranking_import_message"] = f"已导入 {count} 条分区记录。数据来自你上传的表格，请保留其出处。"
                st.rerun()
            except journal_rankings.RankingError as exc:
                st.error(str(exc))
        if message := st.session_state.pop("ranking_import_message", None):
            st.success(message)


def _render_project_selector() -> None:
    st.markdown("#### 导入目标")
    options = _project_options()
    labels = [name for name, _ in options] + ["新建项目"]
    choice = st.selectbox("选择项目", labels, key="discovery_project_choice")
    project_id = None
    new_name = ""
    if choice == "新建项目":
        new_name = st.text_input("新项目名称", key="discovery_new_project_name")
    else:
        project_id = int(options[[name for name, _ in options].index(choice)][1])
    return project_id, new_name


def _resolve_project(project_id: int | None, new_name: str) -> int | None:
    if project_id is not None:
        return project_id
    name = (new_name or "").strip()
    if not name:
        return None
    return db.create_project(name, "文献发现")


def _render_pdf_action(item: dict, key: str) -> None:
    pdf_url = item.get("open_access_url")
    if pdf_url:
        if st.button("下载 PDF 并导入", key=key):
            _download_and_import(item)
        return
    landing = item.get("open_access_landing_url")
    if landing:
        st.link_button("打开来源页面", landing, key=f"oa_{key}")
    else:
        st.caption("来源未提供 PDF 链接")


def _render_results() -> None:
    active_query = st.session_state.get("discovery_query")
    if active_query:
        if st.session_state.get("discovery_expanded_query") == active_query:
            with st.container(border=True):
                st.caption("原始需求")
                st.text(st.session_state.get("discovery_expanded_for", ""))
                st.caption("本次实际使用的英文检索词")
                st.code(active_query, language=None, wrap_lines=True)
                expanded = st.session_state.get("discovery_expanded", {})
                related = expanded.get("en", [])[1:]
                if related:
                    st.caption("其他英文词组供参考 · " + " · ".join(related))
                st.caption("英文词用于查询学术数据库，结果语言以数据源记录为准。")
        else:
            st.caption("本次检索词 · " + active_query)
    items = _ensure_results()
    if not items:
        st.caption("暂无检索结果。可直接检索，或点击「中文搜英文（AI，计费）」。")
        return

    st.markdown(f"#### 检索结果（{len(items)} 篇）")
    for idx, item in enumerate(items):
        paper_card(item)
        cols = st.columns([1, 1, 1, 1, 1, 1])
        key_base = f"d{idx}"
        with cols[0]:
            if item.get("url"):
                st.link_button("查看原文", item["url"], key=f"view_{key_base}")
            else:
                st.caption("无原文链接")
        with cols[1]:
            if st.button("收藏", key=f"save_{key_base}"):
                _save_item(item)
        with cols[2]:
            if st.button("导入资源库", key=f"import_{key_base}"):
                _import_item(item)
        with cols[3]:
            _render_pdf_action(item, f"pdf_{key_base}")
        with cols[4]:
            if st.button("加入对比", key=f"cmp_{key_base}"):
                _add_compare(item)
        with cols[5]:
            if st.button("开始精读", key=f"read_{key_base}"):
                _start_reading(item)
        if item.get("title_zh") == "" and model_interface.is_model_configured():
            if st.button("翻译标题", key=f"tr_{key_base}", type="secondary"):
                with st.spinner("翻译中…"):
                    item["title_zh"] = model_interface.translate_title(item.get("title", ""))
                st.rerun()
        st.divider()


def _checked_item(item: dict) -> dict | None:
    try:
        return literature.validate_candidate(
            item, require_source=bool(item.get("provenance_json") and item.get("provenance_json") != "{}"),
        )
    except literature.LiteratureError as exc:
        st.error(str(exc))
        return None


def _save_item(item: dict) -> None:
    item = _checked_item(item)
    if item is None:
        return
    existing = db.find_saved_item_by_identifiers(
        item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
    )
    if existing:
        st.info("该论文已在收藏夹中。")
        return
    db.save_saved_item(item)
    st.success("已收藏到文献收藏夹。")


def _import_item(item: dict) -> None:
    project_id, new_name = _render_project_selector_value()
    pid = _resolve_project(project_id, new_name)
    if not pid:
        st.error("请选择或填写导入目标项目。")
        return
    try:
        paper, created = literature.import_to_library(pid, item)
    except literature.LiteratureError as exc:
        st.error(str(exc))
        return
    if created:
        st.success(f"已导入《{paper['title']}》。")
    else:
        st.info(f"该论文已存在于资源库（未重复导入）。")


def _render_project_selector_value():
    options = _project_options()
    labels = [name for name, _ in options] + ["新建项目"]
    choice = st.session_state.get("discovery_project_choice")
    project_id = None
    new_name = ""
    if choice == "新建项目":
        new_name = st.session_state.get("discovery_new_project_name", "")
    else:
        if choice in [name for name, _ in options]:
            project_id = int(options[[name for name, _ in options].index(choice)][1])
    return project_id, new_name


def _download_and_import(item: dict) -> None:
    project_id, new_name = _render_project_selector_value()
    pid = _resolve_project(project_id, new_name)
    if not pid:
        st.error("请选择或填写导入目标项目。")
        return
    url = item.get("open_access_url")
    if not url:
        st.error("该论文未提供开放全文链接。")
        return
    try:
        with st.spinner("正在下载并解析开放全文…"):
            dest = Path(UPLOAD_DIR) / "downloads"
            path, digest = literature.download_pdf(url, dest, filename=item.get("title", "paper.pdf") + ".pdf")
            paper, created = literature.import_to_library(pid, item, pdf_path=str(path), pdf_hash=digest)
        if created:
            st.success(f"已下载并导入《{paper['title']}》，共 {paper['page_count']} 页，可直接开始精读。")
        else:
            st.info("该论文已存在，未重复下载导入。")
    except literature.LiteratureError as exc:
        st.error(str(exc))


def _add_compare(item: dict) -> None:
    item = _checked_item(item)
    if item is None:
        return
    existing = db.find_saved_item_by_identifiers(
        item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
    )
    if not existing:
        db.save_saved_item(item)
        existing = db.find_saved_item_by_identifiers(
            item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
        )
    if existing and not db.is_in_compare(existing["id"]):
        db.add_to_compare(existing["id"])
        st.success("已加入待对比列表。")
    elif existing:
        st.info("已在待对比列表中。")


def _start_reading(item: dict) -> None:
    paper = db.find_paper_by_identifiers(
        item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
    )
    if not paper:
        st.error("该论文尚未导入资源库，请先点击“导入资源库”。")
        return
    st.session_state["reading_paper_id"] = paper["id"]
    st.session_state["reader_page"] = 1
    st.rerun()


def _render_batch() -> None:
    items = _ensure_results()
    if not items:
        return
    labels = [f"{i+1}. {it.get('title', '未命名')}" for i, it in enumerate(items)]
    selected = st.multiselect("批量选择论文", labels, key="discovery_selected")
    if not selected:
        return
    cols = st.columns(3)
    with cols[0]:
        if st.button("批量收藏", key="batch_save"):
            for label in selected:
                idx = int(label.split(".", 1)[0]) - 1
                _save_item(items[idx])
            st.rerun()
    with cols[1]:
        if st.button("批量导入资源库", key="batch_import"):
            for label in selected:
                idx = int(label.split(".", 1)[0]) - 1
                _import_item(items[idx])
            st.rerun()
    with cols[2]:
        if st.button("批量加入对比", key="batch_compare"):
            for label in selected:
                idx = int(label.split(".", 1)[0]) - 1
                _add_compare(items[idx])
            st.rerun()


def _render_recommend() -> None:
    items = _ensure_results()
    if not items:
        return
    st.markdown("#### AI 智能推荐")
    context = st.text_input(
        "当前课题 / 需求（用于相关性推荐）",
        placeholder="例如：工业视觉缺陷检测，关注轻量化模型与实时检测",
    )
    if st.button("推荐最值得精读的 5 篇", type="primary", key="discovery_recommend_btn"):
        if not context.strip():
            st.error("请填写当前课题或需求。")
        elif not model_interface.is_model_configured():
            st.error(model_interface.status_message())
        else:
            with st.spinner("AI 正在从真实候选文献中筛选…"):
                try:
                    recs = literature.recommend_top(items, context.strip(), top_n=5)
                except (literature.LiteratureError, model_interface.ModelServiceError) as exc:
                    st.error(str(exc))
                    return
            if not recs:
                st.info("模型未返回有效推荐，请重试或调整需求。")
                return
            for rec in recs:
                with st.container(border=True):
                    st.markdown(f"**{rec.get('title')}**")
                    st.caption(
                        f"类型：{rec.get('recommend_type', '未分类')}　·　"
                        f"年份：{rec.get('year') or '未提供'}"
                    )
                    st.caption(f"推荐理由：{rec.get('recommend_reason', '未提供')}")


def _render_saved() -> None:
    st.markdown("#### 我的文献收藏夹")
    saved = db.list_saved_items()
    if not saved:
        st.caption("暂无收藏。")
        return
    for item in saved:
        paper_card(item)
        cols = st.columns(4)
        with cols[0]:
            if item.get("url"):
                st.link_button("查看原文", item["url"], key=f"sv_view_{item['id']}")
        with cols[1]:
            if st.button("导入资源库", key=f"sv_import_{item['id']}"):
                _import_item(item)
        with cols[2]:
            if st.button("加入对比", key=f"sv_cmp_{item['id']}"):
                _add_compare(item)
        with cols[3]:
            if st.button("删除", key=f"sv_del_{item['id']}", type="secondary"):
                db.delete_saved_item(item["id"])
                st.rerun()
        st.divider()


def _render_compare() -> None:
    st.markdown("#### 待对比文献")
    items = db.list_compare()
    if not items:
        st.caption("暂无待对比文献。可在检索结果或收藏夹中点击“加入对比”。")
        return
    for item in items:
        st.markdown(f"- **{item.get('title')}**（{item.get('year') or '未提供年份'}）")


def render(st) -> None:
    _render_search_bar()
    _render_project_selector()
    _render_results()
    _render_batch()
    _render_recommend()
    st.divider()
    _render_saved()
    st.divider()
    _render_compare()
