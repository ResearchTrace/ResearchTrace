"""Build a Word report from an already-saved comparison snapshot."""
from __future__ import annotations

from hashlib import sha256
from io import BytesIO
import json
import re
import unicodedata


class DocxReportError(ValueError):
    """The saved comparison does not contain a report that can be exported."""


DEFAULT_DIMENSIONS = (
    ("research_question", "研究问题"),
    ("method", "研究方法"),
    ("dataset", "数据集与研究对象"),
    ("metrics", "评价指标"),
    ("results", "主要结果"),
    ("limitations", "局限性"),
)

INK = "293E52"
MUTED = "687C8E"
ACCENT = "557A9D"
PALE = "E7EFF6"
PALE_ALT = "F3F6F9"
WHITE = "FFFFFF"


def _display(value) -> str:
    if value is None or value == "":
        return "未记录"
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    return str(value)


def _nonempty(value) -> bool:
    return value is not None and value != ""


def _paper_id_equal(left, right) -> bool:
    if type(left) is int and type(right) is int:
        return left == right
    if isinstance(left, str) and isinstance(right, str):
        return left == right
    return False


def _matrix_for_paper(matrix, paper_id):
    if not isinstance(matrix, dict):
        return {}
    keys = [paper_id]
    if type(paper_id) is int:
        keys.append(str(paper_id))
    elif isinstance(paper_id, str):
        try:
            keys.append(int(paper_id))
        except ValueError:
            pass
    for key in keys:
        try:
            value = matrix.get(key)
        except TypeError:
            value = None
        if isinstance(value, dict):
            return value
    return {}


def _cell_for_dimension(matrix, key):
    if not isinstance(matrix, dict):
        return {}
    value = matrix.get(key, {})
    return value if isinstance(value, dict) else {}


def _dimensions(report):
    labels = dict(DEFAULT_DIMENSIONS)
    raw = report.get("dimensions")
    if isinstance(raw, (list, tuple)):
        for item in raw:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                key, label = item[0], item[1]
                if isinstance(key, str) and key in labels and isinstance(label, str) and label.strip():
                    labels[key] = label.strip()
    return tuple((key, labels[key]) for key, _ in DEFAULT_DIMENSIONS)


def _source_index(papers):
    index = {}
    for paper in papers:
        if not isinstance(paper, dict):
            continue
        sources = paper.get("sources")
        if not isinstance(sources, list):
            continue
        for source in sources:
            if not isinstance(source, dict) or not isinstance(source.get("key"), str):
                continue
            index.setdefault(source["key"], []).append((paper.get("id"), source))
    return index


def _normalized(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "")
    return re.sub(r"\s+", " ", text).strip()


def _recorded_status(record) -> str:
    if not isinstance(record, dict):
        return "验证状态未记录"
    verified = record.get("verified")
    if verified is True:
        label = "记录标示 verified=true"
    elif verified is False:
        label = "记录标示 verified=false"
    else:
        label = "记录未包含 verified 状态"
    status = record.get("evidence_status")
    return f"{label}；evidence_status={_display(status)}"


def _snapshot_check(record, evidence, expected_paper_id, source_index) -> str:
    if not isinstance(evidence, dict):
        return "来源快照未记录，待人工核对"
    source_key = evidence.get("source_key")
    if not isinstance(source_key, str) or not source_key:
        return "source_key 未记录，待人工核对"
    matches = source_index.get(source_key, [])
    if not matches:
        return "来源快照中未找到 source_key，待人工核对"
    if len(matches) != 1 or not _paper_id_equal(matches[0][0], expected_paper_id):
        return "来源快照的 source_key 所属文献不匹配，待人工核对"

    source = matches[0][1]
    if source.get("key") != source_key:
        return "来源快照的 source_key 不匹配，待人工核对"
    quote = evidence.get("quote")
    text = source.get("text")
    if not isinstance(quote, str) or not quote.strip() or not isinstance(text, str) or not text.strip():
        return "来源快照或引句缺少文本，待人工核对"
    if _normalized(quote) not in _normalized(text):
        return "引句未匹配来源快照文本，待人工核对"

    digest = sha256(text.encode("utf-8")).hexdigest()
    source_hash = source.get("text_sha256")
    evidence_hash = evidence.get("text_sha256")
    if source_hash and source_hash != digest or evidence_hash and evidence_hash != digest:
        return "来源快照文本 hash 不匹配，待人工核对"
    source_version = source.get("file_version")
    evidence_version = evidence.get("file_version")
    if source_version and evidence_version and source_version != evidence_version:
        return "来源快照文件版本不匹配，待人工核对"
    for name in ("page", "paragraph", "library_paper_id"):
        source_value = source.get(name)
        evidence_value = evidence.get(name)
        if source_value is not None and evidence_value is not None and source_value != evidence_value:
            return f"来源快照的 {name} 定位不匹配，待人工核对"

    complete = bool(source_hash and evidence_hash and source_version and evidence_version)
    if complete:
        return "引句、source_key、hash 与文件版本均匹配快照；结论语义待人工核对"
    return "引句与 source_key 可在快照中匹配，但 hash 或文件版本字段不完整；结论语义待人工核对"


def _field(value) -> str:
    return _display(value) if _nonempty(value) else "未记录"


def _ranking_text(paper) -> str:
    rankings = paper.get("journal_rankings")
    if rankings is None:
        rankings = paper.get("journal_ranking")
    if isinstance(rankings, dict):
        rankings = [rankings]
    if isinstance(rankings, list) and rankings:
        entries = []
        for item in rankings:
            if not isinstance(item, dict):
                entries.append(_display(item))
                continue
            entries.append(
                f"体系={_field(item.get('system'))}；年份={_field(item.get('year'))}；"
                f"学科={_field(item.get('category'))}；分区={_field(item.get('zone'))}；"
                f"来源链接={_field(item.get('source_url'))}"
            )
        return "；".join(entries)
    direct = paper.get("journal_quartile", paper.get("quartile"))
    return _field(direct)


def _source_metadata(paper) -> str:
    record = paper.get("source_metadata")
    if not isinstance(record, dict):
        record = paper.get("provenance")
    if not isinstance(record, dict):
        raw = paper.get("provenance_json")
        if isinstance(raw, str) and raw.strip():
            try:
                parsed = json.loads(raw)
            except (TypeError, json.JSONDecodeError):
                parsed = None
            record = parsed if isinstance(parsed, dict) else {}
        else:
            record = {}
    provider = record.get("provider")
    return (
        f"来源={_field(provider)}；记录 ID={_field(record.get('record_id'))}；"
        f"记录 URL={_field(record.get('record_url'))}；采集时间={_field(record.get('retrieved_at'))}"
    )


def _source_paper(papers, paper_id):
    for paper in papers:
        if isinstance(paper, dict) and _paper_id_equal(paper.get("id"), paper_id):
            return paper
    return None


def _set_run(run, *, size=11.25, bold=False, color=INK):
    from docx.oxml.ns import qn
    from docx.shared import Pt, RGBColor

    run.font.name = "Arial"
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:ascii"), "Arial")
    rfonts.set(qn("w:hAnsi"), "Arial")
    rfonts.set(qn("w:eastAsia"), "DengXian")
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)


def _format_paragraph(paragraph, *, indent=True, after=4, before=0, keep=False):
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm, Pt

    paragraph.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    paragraph.paragraph_format.line_spacing = 1.3
    paragraph.paragraph_format.space_before = Pt(before)
    paragraph.paragraph_format.space_after = Pt(after)
    paragraph.paragraph_format.first_line_indent = Cm(0.79) if indent else Cm(0)
    paragraph.paragraph_format.keep_with_next = keep


def _add_body(doc, text, *, color=INK, bold=False, after=4, indent=True):
    paragraph = doc.add_paragraph()
    _format_paragraph(paragraph, indent=indent, after=after)
    run = paragraph.add_run(_display(text))
    _set_run(run, color=color, bold=bold)
    return paragraph


def _add_heading(doc, text, level=1):
    paragraph = doc.add_heading(_display(text), level=level)
    _format_paragraph(paragraph, indent=False, before=9 if level == 1 else 5, after=4, keep=True)
    for run in paragraph.runs:
        _set_run(run, size=13.5 if level == 1 else 11.25, bold=True, color=INK)
    return paragraph


def _shade(cell, fill):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    props = cell._tc.get_or_add_tcPr()
    shading = props.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        props.append(shading)
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:fill"), fill)


def _cell_margins(cell, *, top=90, start=100, bottom=90, end=100):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    props = cell._tc.get_or_add_tcPr()
    margins = props.find(qn("w:tcMar"))
    if margins is None:
        margins = OxmlElement("w:tcMar")
        props.append(margins)
    for side, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        element = margins.find(qn(f"w:{side}"))
        if element is None:
            element = OxmlElement(f"w:{side}")
            margins.append(element)
        element.set(qn("w:w"), str(value))
        element.set(qn("w:type"), "dxa")


def _set_cell_paragraph(paragraph, text, *, bold=False, color=INK, keep=False):
    _format_paragraph(paragraph, indent=False, after=2, keep=keep)
    run = paragraph.add_run(_display(text))
    _set_run(run, bold=bold, color=color)


def _cell_text(cell, text, *, bold=False, color=INK, fill=None):
    cell.text = ""
    cell.vertical_alignment = 0
    paragraph = cell.paragraphs[0]
    _set_cell_paragraph(paragraph, text, bold=bold, color=color)
    _cell_margins(cell)
    if fill:
        _shade(cell, fill)


def _append_page_field(paragraph):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    run = paragraph.add_run()
    _set_run(run, color=MUTED)
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instruction = OxmlElement("w:instrText")
    instruction.set(qn("xml:space"), "preserve")
    instruction.text = " PAGE "
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    result = OxmlElement("w:t")
    result.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.extend((begin, instruction, separate, result, end))


def _evidence_details(evidence):
    if not isinstance(evidence, dict):
        evidence = {}
    return (
        f"来源 kind：{_field(evidence.get('kind'))}；页码：{_field(evidence.get('page'))}；"
        f"段落：{_field(evidence.get('paragraph'))}\n"
        f"file_version：{_field(evidence.get('file_version'))}；"
        f"text_sha256：{_field(evidence.get('text_sha256'))}\n"
        f"source_key：{_field(evidence.get('source_key'))}；"
        f"library_paper_id：{_field(evidence.get('library_paper_id'))}"
    )


def _status_details(record, evidence, paper_id, source_index):
    recorded = _recorded_status(record)
    check = _snapshot_check(record, evidence, paper_id, source_index)
    return f"{recorded}；快照核对：{check}；语义核验：待人工核对。"


def build_comparison_docx(report: dict) -> bytes:
    """Create a Word file using only report data and source snapshots already present."""
    if not isinstance(report, dict) or not isinstance(report.get("papers"), list):
        raise DocxReportError("当前没有可导出的文献对比报告。")
    papers = [paper for paper in report["papers"] if isinstance(paper, dict)]
    if not papers:
        raise DocxReportError("当前报告快照中没有可导出的文献条目。")

    # Import python-docx only when this export is requested so the rest of the app remains usable.
    from docx import Document
    from docx.enum.section import WD_SECTION
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt

    dimensions = _dimensions(report)
    matrix = report.get("matrix") if isinstance(report.get("matrix"), dict) else {}
    source_index = _source_index(papers)
    doc = Document()
    section = doc.sections[0]
    section.start_type = WD_SECTION.CONTINUOUS
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.0)

    normal = doc.styles["Normal"]
    normal.font.name = "Arial"
    normal._element.rPr.rFonts.set(qn("w:ascii"), "Arial")
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), "Arial")
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "DengXian")
    normal.font.size = Pt(11.25)
    normal.paragraph_format.line_spacing = 1.3

    title = doc.add_paragraph()
    _format_paragraph(title, indent=False, after=3, keep=True)
    title.alignment = WD_ALIGN_PARAGRAPH.LEFT
    _set_run(title.add_run("ResearchTrace 文献对比报告"), size=21, bold=True, color=INK)
    subtitle = doc.add_paragraph()
    _format_paragraph(subtitle, indent=False, after=8)
    _set_run(subtitle.add_run("内容取自当前已保存的报告快照；引句定位不代表结论语义已经核验。"), color=MUTED)

    header = section.header.paragraphs[0]
    _format_paragraph(header, indent=False, after=0)
    _set_run(header.add_run("ResearchTrace · 文献对比报告"), color=MUTED)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _format_paragraph(footer, indent=False, after=0)
    _append_page_field(footer)

    _add_heading(doc, "报告摘要与范围", 1)
    _add_body(doc, f"本快照包含 {_display(len(papers))} 篇文献及六个分析维度。以下内容仅整理报告中已有的结论、引句与来源信息，不重新分析、不补查当前文献库。")
    _add_body(doc, "分析维度：" + "、".join(label for _, label in dimensions) + "。", color=MUTED)

    _add_heading(doc, "文献对比摘要表", 1)
    _add_body(doc, "表中逐维度列出每篇文献在当前报告快照中保存的整理结果。详细引句、来源定位及版本信息见后续逐篇详情。", color=MUTED)
    table = doc.add_table(rows=1, cols=3)
    table.style = "Table Grid"
    table.autofit = False
    table.columns[0].width = Cm(2.2)
    table.columns[1].width = Cm(4.2)
    table.columns[2].width = Cm(10.4)
    header_row = table.rows[0]
    tr_pr = header_row._tr.get_or_add_trPr()
    repeat = OxmlElement("w:tblHeader")
    repeat.set(qn("w:val"), "true")
    tr_pr.append(repeat)
    for cell, label, width in zip(header_row.cells, ("分析维度", "文献", "报告整理结果"), (2.2, 4.2, 10.4)):
        cell.width = Cm(width)
        _cell_text(cell, label, bold=True, color=WHITE, fill=ACCENT)
    for paper_index, paper in enumerate(papers):
        paper_id = paper.get("id")
        paper_matrix = _matrix_for_paper(matrix, paper_id)
        title_text = _field(paper.get("title"))
        for dimension_key, label in dimensions:
            row = table.add_row()
            row_pr = row._tr.get_or_add_trPr()
            cant_split = OxmlElement("w:cantSplit")
            row_pr.append(cant_split)
            cells = row.cells
            cells[0].width = Cm(2.2)
            cells[1].width = Cm(4.2)
            cells[2].width = Cm(10.4)
            cell = _cell_for_dimension(paper_matrix, dimension_key)
            value = _field(cell.get("value"))
            evidence = cell.get("evidence") if isinstance(cell.get("evidence"), dict) else None
            status = _status_details(cell, evidence, paper_id, source_index)
            fill = PALE_ALT if paper_index % 2 == 0 else WHITE
            _cell_text(cells[0], label, bold=True, fill=fill)
            _cell_text(cells[1], title_text, fill=fill)
            _cell_text(cells[2], f"{value}\n状态：{status}", fill=fill)

    _add_heading(doc, "逐篇证据详情", 1)
    for paper_index, paper in enumerate(papers, 1):
        paper_id = paper.get("id")
        paper_matrix = _matrix_for_paper(matrix, paper_id)
        _add_heading(doc, f"文献 {paper_index} · {_field(paper.get('title'))}", 2)
        _add_body(doc, f"作者：{_field(paper.get('authors'))}；年份：{_field(paper.get('year'))}；期刊 / 来源：{_field(paper.get('venue'))}。", indent=False)
        _add_body(doc, f"DOI：{_field(paper.get('doi'))}；URL：{_field(paper.get('url'))}。", indent=False)
        _add_body(doc, f"期刊分区：{_ranking_text(paper)}。", indent=False)
        _add_body(doc, f"来源元数据：{_source_metadata(paper)}。", indent=False, after=6)
        for dimension_key, label in dimensions:
            cell = _cell_for_dimension(paper_matrix, dimension_key)
            evidence = cell.get("evidence") if isinstance(cell.get("evidence"), dict) else None
            _add_heading(doc, label, 2)
            _add_body(doc, f"整理结果：{_field(cell.get('value'))}")
            _add_body(doc, "证据定位：" + _evidence_details(evidence), color=MUTED, indent=False)
            _add_body(doc, "状态：" + _status_details(cell, evidence, paper_id, source_index), color=MUTED, indent=False, after=2)
            quote = evidence.get("quote") if isinstance(evidence, dict) else None
            _add_body(doc, "引句：" + _field(quote), indent=False, after=6)

    _add_heading(doc, "跨论文观察", 1)
    insights = report.get("insights")
    if not isinstance(insights, list) or not insights:
        _add_body(doc, "报告快照中未记录跨论文观察。")
    else:
        for insight_index, insight in enumerate(insights, 1):
            if not isinstance(insight, dict):
                continue
            _add_heading(doc, f"观察 {insight_index} · {_field(insight.get('type'))}", 2)
            _add_body(doc, "观察内容：" + _field(insight.get("claim")))
            _add_body(doc, f"记录状态：{_recorded_status(insight)}；语义核验：待人工核对。", color=MUTED, indent=False)
            citations = insight.get("citations")
            if not isinstance(citations, list) or not citations:
                _add_body(doc, "引文与来源定位：未记录。", color=MUTED, indent=False)
                continue
            for citation_index, citation in enumerate(citations, 1):
                if not isinstance(citation, dict):
                    continue
                cited_paper_id = citation.get("paper_id")
                cited_paper = _source_paper(papers, cited_paper_id)
                cited_title = _field(cited_paper.get("title")) if cited_paper else "未记录"
                _add_body(doc, f"引用 {citation_index} · 文献：{cited_title}；paper_id：{_field(cited_paper_id)}。", indent=False)
                _add_body(doc, "证据定位：" + _evidence_details(citation), color=MUTED, indent=False)
                _add_body(doc, "状态：" + _status_details(citation, citation, cited_paper_id, source_index), color=MUTED, indent=False)
                _add_body(doc, "引句：" + _field(citation.get("quote")), indent=False, after=6)

    _add_heading(doc, "可比性边界与核对说明", 1)
    _add_body(doc, _field(report.get("comparability_note")))
    _add_body(doc, "引句与来源快照的匹配只说明文字定位情况，不代表整理结果受到引句语义支持。所有结论的上下文、实验条件和适用范围均待人工核对。分区或来源元数据仅从报告快照读取，缺失时标为未记录。", color=MUTED)

    doc.core_properties.title = "ResearchTrace 文献对比报告"
    doc.core_properties.subject = "基于已保存报告快照的文献对比与证据整理"
    doc.core_properties.author = "ResearchTrace"
    output = BytesIO()
    doc.save(output)
    return output.getvalue()
