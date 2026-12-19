"""首页成果区：最近一次文献对比报告下载。"""
from __future__ import annotations

from datetime import datetime
from html import escape
import json

from .. import db
from ..docx_ui import render_comparison_docx_download


def render(st) -> None:
    stored = db.get_comparison_report()
    with st.container(border=True, key="home_latest_report"):
        st.subheader("最近分析报告")
        if not stored:
            st.caption("生成一份文献对比报告后，在这里查看与下载。")
            st.caption("保留方法、数据集、指标、结果、局限性及原文证据。")
            return

        report = stored["report"]
        papers = report.get("papers", [])
        try:
            updated = datetime.fromisoformat(stored.get("updated_at", "")).astimezone().strftime("%Y-%m-%d %H:%M")
        except (TypeError, ValueError):
            updated = "时间未记录"
        st.caption(f"{len(papers)} 篇文献 · 本机已保存 · {updated}")
        for index, paper in enumerate(papers, 1):
            title = escape(str(paper.get("title") or "未提供标题"), quote=True)
            st.markdown(
                "<div class='rf-home-report-paper'>"
                f"<span class='rf-home-index'>{index:02d}</span>"
                f"<span class='rf-home-paper-title' title='{title}'>{title}</span></div>",
                unsafe_allow_html=True,
            )
        st.caption("报告保留原文摘录与来源定位，结论语义仍需人工核对。")
        render_comparison_docx_download(
            st, report, key="download_latest_comparison_docx"
        )
        with st.expander("原始数据与证据（JSON）"):
            st.download_button(
                "下载对比数据与证据",
                json.dumps(stored, ensure_ascii=False, indent=2).encode("utf-8"),
                "researchflow-comparison.json",
                "application/json",
                key="download_latest_comparison",
                on_click="ignore",
                width="stretch",
            )
