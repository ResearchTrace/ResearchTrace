"""多文献对比：按真实文献证据生成可核验的科研矩阵。"""
from __future__ import annotations

import streamlit as st

from .. import comparison, db
from ..docx_ui import render_comparison_docx_download
from ..ui import section_header


_REPORT_KEY = "paper_comparison_report"
_REPORT_IDS_KEY = "paper_comparison_ids"


def _label(item: dict) -> str:
    title = item.get("title") or "未提供标题"
    year = item.get("year") or "年份未提供"
    return f"{title}（{year}）"


def _render_matrix(report: dict) -> None:
    papers = report["papers"]
    matrix = report["matrix"]

    st.markdown("### 文献对比矩阵")
    st.caption("引句用于定位所引用片段；各项整理结果的语义是否受原文支持，仍需人工核验。缺少来源定位的字段会标为证据不足。")
    for paper in papers:
        st.markdown(f"#### {_label(paper)}")
        st.caption(" · ".join(filter(None, [paper.get("authors"), paper.get("venue"), paper.get("doi") or paper.get("url")])))
        cells = matrix.get(paper["id"], {})
        for key, label in report["dimensions"]:
            cell = cells.get(key, {})
            value = cell.get("value") or "材料未提供"
            evidence = cell.get("evidence")
            with st.expander(f"{label} · {value[:90]}", expanded=False):
                st.write(value)
                if evidence:
                    location = evidence["kind"]
                    if evidence.get("page"):
                        location += f" · 第 {evidence['page']} 页 · 段落 {evidence['paragraph']}"
                    st.caption(f"来源：{location} · 文件版本：{evidence['file_version']}")
                    st.markdown("**可核验原文片段**")
                    st.write(f"> {evidence['quote']}")
                else:
                    st.warning("当前材料没有可核验的原文证据；不要将此项当作确定结论。")
        st.divider()

    st.markdown("### 可比性判断")
    st.info(report["comparability_note"])
    st.markdown(
        "请重点核对研究任务、数据集与划分、预处理、评价指标定义、硬件设备、"
        "推理计时范围及实验随机性。不同条件下的数值不应直接排名。"
    )

    st.markdown("### 跨论文观察")
    insights = report.get("insights", [])
    if not insights:
        st.caption("当前材料不足以形成至少有两篇文献原文支持的共同观察。")
    for insight in insights:
        st.markdown(f"**{insight['type']}**：{insight['claim']}")
        for citation in insight["citations"]:
            paper = next((p for p in papers if p["id"] == citation["paper_id"]), None)
            title = paper["title"] if paper else "来源文献"
            where = citation["kind"]
            if citation.get("page"):
                where += f" · 第 {citation['page']} 页 · 段落 {citation['paragraph']}"
            st.caption(f"{title} · {where}")
            st.write(f"> {citation['quote']}")


def render(st) -> None:
    section_header("多文献分析", "逐篇整理方法与实验，并保留原文证据")
    items = db.list_compare()
    if not items:
        st.info("待对比列表目前为空。请先在「文献发现」中把真实检索结果加入对比列表。")
        return

    items = items[: comparison.MAX_PAPERS]
    labels = {int(item["id"]): _label(item) for item in items}
    report = st.session_state.get(_REPORT_KEY)
    if not report:
        stored = db.get_comparison_report()
        if stored:
            report = stored["report"]
            st.session_state[_REPORT_KEY] = report
            st.session_state[_REPORT_IDS_KEY] = stored["paper_ids"]
    default_ids = [
        paper_id for paper_id in st.session_state.get(_REPORT_IDS_KEY, [])
        if paper_id in labels
    ]
    if not default_ids:
        default_ids = list(labels)

    selected_ids = st.multiselect(
        "选择参与对比的文献（最多 5 篇）",
        options=list(labels),
        default=default_ids[: comparison.MAX_PAPERS],
        format_func=lambda paper_id: labels[paper_id],
        max_selections=comparison.MAX_PAPERS,
        key="comparison_selection",
    )
    selected_items = [item for item in items if int(item["id"]) in selected_ids]

    with st.expander("本次分析使用哪些材料？", expanded=False):
        st.write("已导入全文的文献优先使用本地段落；否则使用检索数据源提供的摘要。")
        for item in selected_items:
            imported = db.find_paper_by_identifiers(
                item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
            )
            has_full_text = bool(imported and db.get_paragraphs(imported["id"]))
            st.markdown(
                f"- **{_label(item)}**："
                + ("本地 PDF 全文" if has_full_text else "数据库摘要" if item.get("abstract") else "无可用摘要")
            )

    st.warning(
        "生成矩阵会通过华龙 AI 调用一次模型并产生实际费用。结果只整理所提供的论文材料；"
        "这不是经过统一实验条件复现的排行榜。"
    )
    if st.button(
        "生成有据可查的对比矩阵（会调用模型）",
        type="primary",
        key="comparison_generate",
        disabled=len(selected_items) < 2,
    ):
        with st.spinner("正在逐篇提取方法、指标和结果，并核验引用片段…"):
            try:
                report = comparison.compare_saved_literature(selected_items)
                st.session_state[_REPORT_KEY] = report
                st.session_state[_REPORT_IDS_KEY] = selected_ids
                db.save_comparison_report(selected_ids, report)
            except comparison.ComparisonError as exc:
                st.error(str(exc))
            except Exception as exc:  # noqa: BLE001
                st.error(f"对比暂未完成：{exc}")

    if len(selected_items) < 2:
        st.caption("至少选择两篇文献后才能生成对比矩阵。")

    report = st.session_state.get(_REPORT_KEY)
    if report and st.session_state.get(_REPORT_IDS_KEY) == selected_ids:
        render_comparison_docx_download(
            st, report, key="download_current_comparison_docx"
        )
        if st.button("保存当前报告到本机", help="覆盖上次保存的报告，无需重新调用模型"):
            db.save_comparison_report(selected_ids, report)
            st.success("已保存，可在「首页」下载。")
        _render_matrix(report)
    elif report:
        st.caption("文献选择已变化。点击“生成对比矩阵”以更新结果。")
