"""共享 UI 组件与样式助手。"""
from __future__ import annotations

import html
import json

import streamlit as st

from .identity import public_url
from .journal_rankings import label as ranking_label, match as match_rankings, records as ranking_records


def section_header(title: str, subtitle: str | None = None) -> None:
    """Consistent editorial page header shared by all research workspaces."""
    safe_title = html.escape(str(title))
    safe_subtitle = html.escape(str(subtitle)) if subtitle else ""
    st.markdown(
        "<div class='rf-page-head'>"
        "<div class='rf-page-eyebrow'>RESEARCHTRACE / WORKSPACE</div>"
        f"<div class='rf-page-title'>{safe_title}</div>"
        + (f"<div class='rf-page-subtitle'>{safe_subtitle}</div>" if safe_subtitle else "")
        + "</div>",
        unsafe_allow_html=True,
    )


def dev_placeholder(title: str, description: str, bullets: list[str] | None = None) -> None:
    """统一的“开发中”占位组件，明确告知用户该功能尚未实现，避免伪造结果。"""
    with st.container(border=True):
        st.markdown(
            f"<span style='color:#557a9d;font-weight:600;'>●</span> **{title} · 开发中**",
            unsafe_allow_html=True,
        )
        st.markdown(description)
        if bullets:
            for item in bullets:
                st.markdown(f"- {item}")


def paper_card(item: dict) -> None:
    """Present source metadata separately from AI suggestions and journal rankings."""
    with st.container(border=True):
        st.text(item.get("title") or "未提供标题")
        if item.get("title_zh"):
            st.caption(f"AI 译名 · {item['title_zh']}")
        st.caption(f"作者 · {item.get('authors') or '未提供'}")
        st.caption(f"发表 · {item.get('year') or '未提供'}　期刊 / 会议 · {item.get('venue') or '未提供'}")
        st.caption(f"论文类型 · {item.get('paper_type') or '未提供'}")
        try:
            provenance = json.loads(item.get("provenance_json") or "{}")
        except (TypeError, json.JSONDecodeError):
            provenance = {}
        if not isinstance(provenance, dict):
            provenance = {}
        basis = item.get("type_basis") or provenance.get("type_basis")
        if basis:
            st.caption(f"类型依据 · {basis}")
        st.caption(f"DOI · {item.get('doi') or '未提供'}　arXiv · {item.get('arxiv_id') or '未提供'}")
        count = item.get("cited_by")
        st.caption(f"引用次数 · {count if type(count) is int else '未提供'}　PDF 链接 · {'有' if item.get('open_access_url') else '未取得'}")
        if item.get("open_access_landing_url") and not item.get("open_access_url"):
            st.caption("全文页面 · 可打开来源页面手动查看，是否可下载由出版方决定")
        if item.get("abstract"):
            st.text(item["abstract"][:600])
        else:
            st.caption("摘要 · 未提供")
        source_url = public_url(provenance.get("record_url") or item.get("source_record_url") or "")
        if source_url:
            source = str(item.get("source") or provenance.get("provider") or "学术数据库")
            st.caption(f"题录出处 · {source}。题录记录不代表研究结论已核验。")
            st.markdown(f"<a href='{html.escape(source_url, quote=True)}' target='_blank' rel='noopener noreferrer'>查看题录出处</a>", unsafe_allow_html=True)
        else:
            st.caption("题录出处待复核 · 本地导入或历史记录，未附数据源快照")
        rankings = item.get("journal_rankings")
        if rankings is None:
            rankings = match_rankings(item, ranking_records())
        if rankings:
            for ranking in rankings:
                st.caption("期刊分区 · " + ranking_label(ranking))
                link = public_url(ranking.get("source_url") or "")
                if link:
                    st.markdown(f"<a href='{html.escape(link, quote=True)}' target='_blank' rel='noopener noreferrer'>分区表提供的出处</a>", unsafe_allow_html=True)
            st.caption("分区来自用户导入的本机表，保留体系、年份与学科。")
        else:
            st.caption("期刊分区 · 未核实 / 本机分区表未覆盖")
        if item.get("relevance") or item.get("reason"):
            st.caption(f"相关性 · {item.get('relevance') or '未提供'}")
            if item.get("reason"):
                st.caption(f"匹配说明 · {item['reason']}")


def stat_row(items: list[tuple[str, int]]) -> None:
    """顶部统计卡片行。items: [(标签, 数值)]"""
    cols = st.columns(len(items))
    for col, (label, value) in zip(cols, items):
        with col:
            st.metric(label=label, value=value)


CATEGORY_COLORS = {
    "核心观点与创新点": "#eab308",
    "研究方法与技术细节": "#2563eb",
    "实验数据与研究结果": "#16a34a",
    "研究局限与疑问": "#dc2626",
    "个人科研灵感": "#7c3aed",
}

STATUS_COLORS = {
    "原文支持": "#16a34a",
    "AI综合分析": "#557a9d",
    "待验证假设": "#d97706",
    "证据不足": "#dc2626",
}


def category_color(category: str) -> str:
    return CATEGORY_COLORS.get(category, "#6b7280")


def status_color(status: str) -> str:
    return STATUS_COLORS.get(status, "#6b7280")


def badge(text: str, kind: str) -> None:
    """渲染彩色小标签。kind: category / status / neutral"""
    if kind == "category":
        color = category_color(text)
    elif kind == "status":
        color = status_color(text)
    else:
        color = "#6b7280"
    st.markdown(
        f"<span style='display:inline-block;padding:1px 8px;border-radius:999px;"
        f"font-size:15px;font-weight:600;color:#fff;background:{color};'>{html.escape(str(text))}</span>",
        unsafe_allow_html=True,
    )
