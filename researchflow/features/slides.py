"""组会助手：从待对比列表或已核验报告导出可编辑 PPTX。"""
from __future__ import annotations

from datetime import datetime
from io import BytesIO
from pathlib import Path

import streamlit as st
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches, Pt

from .. import db
from ..config import DATA_DIR
from ..ui import section_header

INK = RGBColor(16, 42, 67)
TEAL = RGBColor(8, 120, 111)
MUTED = RGBColor(91, 107, 125)
PALE = RGBColor(242, 248, 250)
WHITE = RGBColor(255, 255, 255)


def _text(shape, text: str, size=16, color=INK, bold=False):
    frame = shape.text_frame
    frame.clear()
    frame.word_wrap = True
    frame.margin_left = Inches(.12)
    frame.margin_right = Inches(.12)
    frame.margin_top = Inches(.06)
    frame.margin_bottom = Inches(.05)
    for index, line in enumerate(str(text).splitlines() or [""]):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        paragraph.text = line
        paragraph.font.name = "Aptos"
        paragraph.font.size = Pt(size)
        paragraph.font.bold = bold
        paragraph.font.color.rgb = color
        paragraph.space_after = Pt(5)
    return shape


def _base(prs: Presentation, title: str, kicker: str):
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    bar = slide.shapes.add_shape(1, Inches(.55), Inches(.42), Inches(.48), Inches(.055))
    bar.fill.solid(); bar.fill.fore_color.rgb = TEAL; bar.line.fill.background()
    _text(slide.shapes.add_textbox(Inches(.55), Inches(.58), Inches(12.15), Inches(.55)), title, 25, INK, True)
    _text(slide.shapes.add_textbox(Inches(.58), Inches(1.13), Inches(12), Inches(.3)), kicker, 10, MUTED)
    _text(slide.shapes.add_textbox(Inches(.58), Inches(7.12), Inches(12), Inches(.22)), "研迹 ResearchFlow  ·  文献事实请以对应原文为准", 8, MUTED)
    return slide


def _value(report, paper_id, key):
    cell = report["matrix"].get(paper_id, {}).get(key, {})
    value = cell.get("value") or "材料未提供"
    if cell.get("verified") and cell.get("evidence"):
        return value, cell["evidence"]
    return "证据不足，待核对", None


def _reading_deck(papers: list[dict], title: str, goal: str, next_step: str) -> tuple[bytes, dict]:
    """Format real catalog metadata and abstracts; this draft never uses AI."""
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    prs.core_properties.title = title
    prs.core_properties.subject = "使用真实学术题录与摘要生成的文献导读初稿"
    prs.core_properties.author = "研迹 ResearchFlow"

    cover = _base(prs, title, "LITERATURE BRIEF  /  文献导读初稿")
    _text(cover.shapes.add_textbox(Inches(.8), Inches(2.0), Inches(11.7), Inches(1.25)), goal, 24, TEAL, True)
    _text(cover.shapes.add_textbox(Inches(.8), Inches(4.0), Inches(11.7), Inches(1.0)),
          f"本次纳入 {len(papers)} 篇文献。题录和摘要来自检索数据源；未对全文进行核验。", 17, INK)

    for index, paper in enumerate(papers, 1):
        slide = _base(prs, f"文献 {index:02d}  /  摘要导读", "SOURCE  /  不将摘要推断扩写为全文结论")
        title_text = paper.get("title") or "未提供标题"
        _text(slide.shapes.add_textbox(Inches(.7), Inches(1.68), Inches(11.8), Inches(1.0)), title_text[:160], 18, INK, True)
        _text(slide.shapes.add_textbox(Inches(.8), Inches(2.72), Inches(11.5), Inches(.75)),
              f"{paper.get('authors') or '作者未提供'}  ·  {paper.get('year') or '年份未提供'}  ·  {paper.get('venue') or '来源未提供'}", 11, MUTED)
        abstract = " ".join((paper.get("abstract") or "").split())
        _text(slide.shapes.add_textbox(Inches(.85), Inches(3.65), Inches(11.4), Inches(2.45)),
              abstract[:1100] if abstract else "数据源未提供摘要。请查阅开放全文或补充上传 PDF。", 15, INK)
        _text(slide.shapes.add_textbox(Inches(.85), Inches(6.24), Inches(11.4), Inches(.45)),
              paper.get("doi") or paper.get("url") or "来源链接未提供", 9, TEAL)

    end = _base(prs, "讨论与下一步", "DISCUSSION  /  计划由汇报者填写")
    _text(end.shapes.add_textbox(Inches(.85), Inches(2.0), Inches(11.4), Inches(1.35)),
          "讨论问题：研究任务、数据集、指标与实验条件是否一致？哪些结论需要查阅全文确认？", 21, INK, True)
    _text(end.shapes.add_textbox(Inches(.85), Inches(4.0), Inches(11.4), Inches(1.2)),
          "下一步计划：" + (next_step.strip() or "请依据实际课题补充，不自动编造实验进展。"), 16, TEAL)
    output = BytesIO()
    prs.save(output)
    return output.getvalue(), {"slides": len(prs.slides), "evidence": 0}


def _build_deck(report: dict, title: str, goal: str, next_step: str, figure: dict | None) -> tuple[bytes, dict]:
    papers = report["papers"]
    evidence = []
    markers = {}
    for paper in papers:
        for key, label in report["dimensions"]:
            value, source = _value(report, paper["id"], key)
            if source:
                evidence.append({"paper": paper, "label": label, "value": value, **source})
                markers[(paper["id"], key)] = f"E{len(evidence):02d}"

    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    prs.core_properties.title = title
    prs.core_properties.subject = "根据已选文献和证据生成的组会汇报"
    prs.core_properties.author = "研迹 ResearchFlow"

    cover = prs.slides.add_slide(prs.slide_layouts[6])
    fill = cover.background.fill
    fill.solid()
    fill.fore_color.rgb = INK
    accent = cover.shapes.add_shape(1, Inches(.86), Inches(1.28), Inches(.72), Inches(.08))
    accent.fill.solid()
    accent.fill.fore_color.rgb = TEAL
    accent.line.fill.background()
    _text(cover.shapes.add_textbox(Inches(.9), Inches(1.62), Inches(11.4), Inches(1.75)), title, 32, WHITE, True)
    _text(cover.shapes.add_textbox(Inches(.94), Inches(3.64), Inches(10.8), Inches(1.05)), goal, 20, RGBColor(210, 226, 235))
    _text(cover.shapes.add_textbox(Inches(.94), Inches(6.62), Inches(11.5), Inches(.3)),
          f"{len(papers)} 篇文献  ·  {datetime.now().strftime('%Y-%m-%d')}  ·  引文标记可在末页核对", 11, RGBColor(174, 197, 211))

    slide = _base(prs, "本次汇报范围", "DATASET  /  本次仅依据已选材料，不推断未提供的实验")
    body = slide.shapes.add_textbox(Inches(.8), Inches(1.75), Inches(11.8), Inches(4.85))
    body.text_frame.clear()
    body.text_frame.word_wrap = True
    for index, paper in enumerate(papers, 1):
        paragraph = body.text_frame.paragraphs[0] if index == 1 else body.text_frame.add_paragraph()
        paragraph.text = f"{index:02d}  {paper.get('title') or '未提供标题'}  ({paper.get('year') or '年份未提供'})"
        paragraph.font.name = "Aptos"
        paragraph.font.size = Pt(19)
        paragraph.font.bold = True
        paragraph.font.color.rgb = INK
        paragraph.space_after = Pt(7)
        detail = body.text_frame.add_paragraph()
        detail.text = f"{paper.get('authors') or '作者未提供'}  ·  {paper.get('venue') or '来源未提供'}"
        detail.font.name = "Aptos"
        detail.font.size = Pt(12)
        detail.font.color.rgb = MUTED
        detail.space_after = Pt(15)

    slide = _base(prs, "方法与研究对象", "METHOD  /  摘录自原文或检索摘要；E 标记对应末页来源")
    table = slide.shapes.add_table(len(papers) + 1, 4, Inches(.55), Inches(1.72), Inches(12.2),
                                   Inches(min(4.9, 1 + .62 * len(papers)))).table
    for index, width in enumerate([3.1, 3.1, 3.0, 3.0]):
        table.columns[index].width = Inches(width)
    for column, value in enumerate(["论文", "研究问题", "研究方法", "数据集 / 对象"]):
        cell = table.cell(0, column)
        cell.fill.solid()
        cell.fill.fore_color.rgb = INK
        cell.vertical_anchor = MSO_ANCHOR.MIDDLE
        _text(cell, value, 12, WHITE, True)
    for row, paper in enumerate(papers, 1):
        values = [paper.get("title", "未提供标题")]
        for key in ("research_question", "method", "dataset"):
            value, _ = _value(report, paper["id"], key)
            marker = markers.get((paper["id"], key))
            values.append(f"{value[:150]} [{marker}]" if marker else value[:150])
        for column, value in enumerate(values):
            cell = table.cell(row, column)
            cell.fill.solid()
            cell.fill.fore_color.rgb = PALE if row % 2 else WHITE
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            _text(cell, value, 10 if column else 11, INK, column == 0)
    _text(slide.shapes.add_textbox(Inches(.65), Inches(6.28), Inches(12), Inches(.42)),
          "AI 摘录已核对引用片段是否存在；仍需汇报者确认片段是否充分支持该概括。", 10, MUTED)

    for offset in range(0, len(papers), 2):
        slide = _base(prs, "指标、结果与局限", "RESULTS  /  不同实验条件下的数值不可直接排名")
        y = 1.68
        for paper in papers[offset:offset + 2]:
            _text(slide.shapes.add_textbox(Inches(.7), Inches(y), Inches(11.8), Inches(.38)),
                  f"{paper.get('title') or '未提供标题'} ({paper.get('year') or '年份未提供'})", 14, TEAL, True)
            y += .43
            for key, label in (("metrics", "指标"), ("results", "报告结果"), ("limitations", "局限")):
                value, source = _value(report, paper["id"], key)
                marker = markers.get((paper["id"], key))
                _text(slide.shapes.add_textbox(Inches(.86), Inches(y), Inches(11.5), Inches(.55)),
                      f"{label}：{value[:125]}" + (f" [{marker}]" if marker else ""), 10, INK if source else MUTED)
                y += .58
            y += .16
        _text(slide.shapes.add_textbox(Inches(.7), Inches(6.48), Inches(11.9), Inches(.4)),
              report["comparability_note"][:220], 9, MUTED)

    discussion = _base(prs, "讨论与下一步", "DISCUSSION  /  下一步由汇报者填写，不自动编造实验进展")
    _text(discussion.shapes.add_textbox(Inches(.85), Inches(2), Inches(11.5), Inches(1.2)),
          "汇报目标：" + (goal or "基于所选论文梳理方法与证据"), 18, INK, True)
    _text(discussion.shapes.add_textbox(Inches(.85), Inches(4), Inches(11.5), Inches(1.2)),
          "下一步：" + (next_step.strip() or "请根据实际课题与导师讨论后填写。"), 16, TEAL)

    if figure and figure.get("png"):
        slide = _base(prs, figure.get("title") or "方法示意图", "METHOD FIGURE  /  方法示意，需对照原文核验")
        with Image.open(BytesIO(figure["png"])) as picture:
            width, height = picture.size
        scale = min(12 / width, 4.7 / height)
        slide.shapes.add_picture(BytesIO(figure["png"]), Inches((13.333-width*scale)/2), Inches(1.65+(4.7-height*scale)/2), width=Inches(width*scale))
        _text(slide.shapes.add_textbox(Inches(.7), Inches(6.55), Inches(11.9), Inches(.35)), figure.get("source", "用户整理"), 9, MUTED)

    for offset in range(0, len(evidence), 3):
        slide = _base(prs, "证据与参考文献", "REFERENCES  /  原文摘录与段落位置")
        y = 1.65
        for index, item in enumerate(evidence[offset:offset + 3], offset + 1):
            paper = item["paper"]
            where = item.get("kind", "来源")
            if item.get("page"):
                where += f" · 第 {item['page']} 页 · 段落 {item.get('paragraph')}"
            _text(slide.shapes.add_textbox(Inches(.7), Inches(y), Inches(11.9), Inches(.35)),
                  f"[E{index:02d}] {paper.get('title','')} · {item['label']} · {where}", 10, TEAL, True)
            y += .34
            _text(slide.shapes.add_textbox(Inches(.9), Inches(y), Inches(11.4), Inches(.76)), item["quote"][:220], 9, INK)
            y += .78
            _text(slide.shapes.add_textbox(Inches(.9), Inches(y), Inches(11.4), Inches(.23)),
                  paper.get("doi") or paper.get("url") or "来源标识未提供", 8, MUTED)
            y += .47

    output = BytesIO()
    prs.save(output)
    return output.getvalue(), {"slides": len(prs.slides), "evidence": len(evidence)}


def render(st) -> None:
    section_header("组会助手", "使用已选文献或本机保存的对比报告，导出可编辑 PPTX")
    queue = {paper["id"]: paper for paper in db.list_compare()}
    stored = db.get_comparison_report()
    report = st.session_state.get("paper_comparison_report") or (stored or {}).get("report")
    if not queue and not report:
        st.info("先在文献发现选择论文加入待对比；也可以在文献分析生成并保存对比报告。")
        return

    mode = "文献导读"
    if report:
        mode = st.radio("汇报素材", ["文献导读", "对比报告"], horizontal=True, key="meeting_material_mode")
    if mode == "文献导读":
        papers_by_id = queue
        if not papers_by_id and report:
            papers_by_id = {paper["id"]: paper for paper in report["papers"]}
        ids = list(papers_by_id)
        st.caption(f"文献导读 · {len(ids)} 篇待对比题录；不调用模型")
        selected_ids = st.multiselect("选择本次文献", ids, default=ids[:3], max_selections=5,
                                      format_func=lambda item_id: papers_by_id[item_id].get("title", "未提供标题"),
                                      key="meeting_papers")
        papers = [papers_by_id[item_id] for item_id in selected_ids]
        goal = st.text_input("汇报目标", "梳理研究问题与方法", key="meeting_goal_lit")
    else:
        papers = report["papers"]
        goal = st.text_input("汇报目标", "整理方法差异、实验条件与证据", key="meeting_goal_report")
        st.caption(f"使用 {len(papers)} 篇已分析文献，不重新调用模型。")

    st.text("本次文献：" + "；".join(paper.get("title", "未提供标题") for paper in papers))
    title = st.text_input("汇报标题", "文献导读" if mode == "文献导读" else "文献方法与证据对比", max_chars=48)
    next_step = st.text_input("下一步计划（按实际填写，可留空）", max_chars=120)
    if st.button("生成可编辑的 16:9 PPTX", type="primary", disabled=not papers, key="meeting_generate"):
        with st.spinner("正在排版幻灯片…"):
            try:
                if mode == "文献导读":
                    payload, meta = _reading_deck(papers, title, goal, next_step)
                else:
                    payload, meta = _build_deck(report, title, goal, next_step, st.session_state.get("meeting_figure"))
                folder = DATA_DIR / "exports"
                folder.mkdir(parents=True, exist_ok=True)
                name = datetime.now().strftime("researchflow-meeting-%Y%m%d-%H%M%S-%f.pptx")
                path = folder / name
                path.write_bytes(payload)
                st.session_state["meeting_ppt_bytes"] = payload
                st.session_state["meeting_ppt_path"] = str(path)
                st.session_state["meeting_ppt_meta"] = meta
            except Exception as exc:  # noqa: BLE001
                st.error(f"PPT 生成失败：{exc}")
    payload = st.session_state.get("meeting_ppt_bytes")
    if payload:
        meta = st.session_state.get("meeting_ppt_meta", {})
        st.success(f"已生成 {meta.get('slides',0)} 页，可核验引用 {meta.get('evidence',0)} 条。")
        st.download_button("下载 PPTX", payload, Path(st.session_state.get("meeting_ppt_path", "组会汇报.pptx")).name,
                           "application/vnd.openxmlformats-officedocument.presentationml.presentation", type="primary")
