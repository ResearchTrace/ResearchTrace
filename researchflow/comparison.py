"""Evidence-grounded cross-paper comparison."""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata

from . import db, model_interface
from .pdf import pdf_file_version

DIMENSIONS = (
    ("research_question", "研究问题"),
    ("method", "研究方法"),
    ("dataset", "数据集与研究对象"),
    ("metrics", "评价指标"),
    ("results", "主要结果"),
    ("limitations", "局限性"),
)
MAX_PAPERS = 5
MAX_CHARS_PER_SOURCE = 3200


class ComparisonError(Exception):
    """文献对比任务无法安全完成。"""


def _normalized(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").casefold()
    return re.sub(r"\s+", " ", text).strip()


def _paper_sources(item: dict) -> list[dict]:
    """Bind each excerpt to the file and text snapshot used at preparation time."""
    try:
        paper = db.find_paper_by_identifiers(
            item.get("doi", ""), item.get("arxiv_id", ""), item.get("title", "")
        )
    except ValueError:
        paper = None
    sources: list[dict] = []
    version = _file_version(paper) if paper else ""
    if paper and version:
        total_chars = 0
        for para in db.get_paragraphs(paper["id"]):
            text = (para.get("text") or "").strip()[:900]
            text = text[:MAX_CHARS_PER_SOURCE - total_chars]
            if not text:
                continue
            sources.append({
                "key": f"s{item['id']}-p{paper['id']}-pg{para['page_number']}-i{para['para_index']}",
                "page": para["page_number"], "paragraph": para["para_index"],
                "text": text, "kind": "全文段落", "library_paper_id": paper["id"],
                "file_version": version,
                "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            })
            total_chars += len(text)
            if total_chars >= MAX_CHARS_PER_SOURCE:
                break
        if _file_version(paper) != version:
            sources = []
    abstract = item.get("abstract")
    if not sources and isinstance(abstract, str) and abstract.strip():
        text = abstract.strip()[:MAX_CHARS_PER_SOURCE]
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        sources.append({
            "key": f"s{item['id']}-abstract", "page": None, "paragraph": None,
            "text": text, "kind": "数据库摘要", "library_paper_id": None,
            "file_version": "abstract-sha256-" + digest, "text_sha256": digest,
        })
    return sources


def _parse_response(raw: str) -> dict:
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.I)
    try:
        result = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise ComparisonError("模型返回格式无法解析。请缩小对比范围后重试。") from exc
    if not isinstance(result, dict) or not isinstance(result.get("papers"), list):
        raise ComparisonError("模型返回内容缺少文献对比表。请重试。")
    return result


def _prepare(items: list[dict]) -> tuple[list[dict], dict[str, dict]]:
    prepared = []
    evidence_by_key: dict[str, dict] = {}
    for item in items[:MAX_PAPERS]:
        if not isinstance(item, dict) or type(item.get("id")) is not int or any(p["id"] == item["id"] for p in prepared):
            raise ComparisonError("对比候选必须使用互不重复的整数文献 ID。")
        sources = _paper_sources(item)
        prepared_item = {
            "id": int(item["id"]),
            "title": item.get("title") or "未提供标题",
            "authors": item.get("authors") or "未提供作者",
            "year": item.get("year") or "未提供年份",
            "venue": item.get("venue") or "未提供来源",
            "doi": item.get("doi") or "",
            "url": item.get("url") or "",
            "sources": sources,
        }
        prepared.append(prepared_item)
        for source in sources:
            evidence_by_key[source["key"]] = {**source, "paper_id": int(item["id"])}
    return prepared, evidence_by_key


def _quote_exists(quote: str, source: dict | None) -> bool:
    """Check a substantive contiguous excerpt only, without judging the claim's meaning."""
    if not isinstance(quote, str) or not source:
        return False
    quote = unicodedata.normalize("NFKC", quote).strip()
    cjk = re.findall(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]", quote)
    words = [word for word in re.findall(r"[^\W\d_]+(?:['’-][^\W\d_]+)*", quote, flags=re.UNICODE)
             if not re.search(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]", word)]
    if len(cjk) < 12 and len(words) < 4:
        return False
    return bool(quote and _normalized(quote) in _normalized(source["text"]))


def _missing_cell(value: str = "证据不足，需人工核对原文") -> dict:
    return {"value": value, "evidence": None, "verified": False,
            "evidence_status": "insufficient_evidence", "semantic_verified": False}


def _validated_cells(response: dict, items: list[dict], evidence: dict[str, dict]) -> dict[int, dict]:
    by_id = {item["id"]: item for item in items if type(item.get("id")) is int}
    result: dict[int, dict] = {}
    for candidate in response["papers"]:
        if not isinstance(candidate, dict):
            continue
        paper_id = candidate.get("id")
        if type(paper_id) is not int or paper_id not in by_id or paper_id in result:
            continue
        cells = {}
        for key, _ in DIMENSIONS:
            field = candidate.get(key)
            if not isinstance(field, dict):
                cells[key] = _missing_cell("材料未提供")
                continue
            value, quote, source_key = field.get("value"), field.get("quote"), field.get("source_key")
            source = evidence.get(source_key) if isinstance(source_key, str) else None
            if not (isinstance(value, str) and value.strip() and source
                    and source["paper_id"] == paper_id and _quote_exists(quote, source)):
                cells[key] = _missing_cell()
                continue
            cells[key] = {
                "value": value.strip(),
                "evidence": {name: source.get(name) for name in (
                    "kind", "page", "paragraph", "file_version", "library_paper_id", "text_sha256"
                )},
                # Compatibility with the UI: verified means only that the quoted text exists.
                "verified": True, "evidence_status": "quote_found_semantics_unchecked", "semantic_verified": False,
            }
            cells[key]["evidence"].update(quote=quote.strip(), source_key=source_key)
        result[paper_id] = cells
    for paper_id in by_id:
        result.setdefault(paper_id, {key: _missing_cell() for key, _ in DIMENSIONS})
    return result


def _validated_insights(response: dict, evidence: dict[str, dict]) -> list[dict]:
    accepted = []
    valid_types = {"共同主题", "方法差异", "待验证问题"}
    insights = response.get("insights")
    for insight in insights if isinstance(insights, list) else []:
        if not isinstance(insight, dict):
            continue
        kind, claim = insight.get("type"), insight.get("claim")
        citations = insight.get("citations", [])
        if not isinstance(kind, str) or kind not in valid_types or not isinstance(claim, str) or not claim.strip() or not isinstance(citations, list):
            continue
        verified = []
        for citation in citations:
            if not isinstance(citation, dict) or type(citation.get("paper_id")) is not int:
                continue
            source_key, quote, paper_id = citation.get("source_key"), citation.get("quote"), citation["paper_id"]
            source = evidence.get(source_key) if isinstance(source_key, str) else None
            if source and source["paper_id"] == paper_id and _quote_exists(quote, source):
                verified.append({
                    **{name: source.get(name) for name in (
                        "kind", "page", "paragraph", "file_version", "library_paper_id", "text_sha256"
                    )},
                    "paper_id": paper_id, "source_key": source["key"], "quote": quote.strip(),
                    "evidence_status": "quote_found_semantics_unchecked", "semantic_verified": False,
                })
        if len({citation["paper_id"] for citation in verified}) >= 2:
            accepted.append({"type": kind, "claim": claim.strip(), "citations": verified,
                             "evidence_status": "quote_found_semantics_unchecked", "semantic_verified": False})
    return accepted[:6]


def _file_version(paper: dict) -> str:
    """Inspect only the already-selected source, never repeat the identity lookup."""
    if not paper.get("pdf_path"):
        return ""
    try:
        version = pdf_file_version(paper["pdf_path"])
        stored = paper.get("pdf_hash")
        if not isinstance(stored, str) or not re.fullmatch(r"sha256-(?:[0-9a-f]{12}|[0-9a-f]{16}|[0-9a-f]{64})", stored):
            return ""
        return version if stored.startswith(version) else ""
    except (OSError, ValueError):
        return ""


def compare_saved_literature(saved_items: list[dict]) -> dict:
    """Build a matrix with located quotes, leaving semantic support for human review."""
    if not model_interface.is_model_configured():
        raise ComparisonError(model_interface.status_message())
    items = saved_items[:MAX_PAPERS]
    if len(items) < 2:
        raise ComparisonError("至少选择两篇文献后再开始对比。")
    prepared, evidence = _prepare(items)
    available = [paper for paper in prepared if paper["sources"]]
    if len(available) < 2:
        raise ComparisonError("至少两篇文献需要有已导入全文或真实摘要，当前材料不足以进行比较。")

    system = (
        "你是严谨的科研文献分析助手。仅依据传入的来源片段抽取事实，不使用外部知识。"
        "对每篇论文的每个字段，必须引用同一篇论文来源中的一段连续原文，quote须逐字复制；"
        "引句至少包含四个英文单词，或十二个中日韩文字。引句定位不代表结论语义已获确认。"
        "source_key必须来自该论文sources。没有依据则value填写‘材料未提供’，quote和source_key留空。"
        "不得推断未报告的硬件、划分、参数、显著性、因果或性能排名。"
        "只返回JSON对象：{\"papers\":[{\"id\":整数,\"research_question\":{\"value\":\"...\",\"source_key\":\"...\",\"quote\":\"...\"},"
        "\"method\":{...},\"dataset\":{...},\"metrics\":{...},\"results\":{...},\"limitations\":{...}}],"
        "\"insights\":[{\"type\":\"共同主题|方法差异|待验证问题\",\"claim\":\"...\","
        "\"citations\":[{\"paper_id\":整数,\"source_key\":\"...\",\"quote\":\"逐字原文\"}]}]}。"
    )
    prompt = (
        "按原始论文ID逐篇抽取研究问题、方法、数据集/研究对象、评价指标、结果、局限性。"
        "每个字段最多写一句，不能将跨论文解释写成作者原话。没有全文或摘要的论文全部填写材料未提供。"
        "可选insights仅用于提出共同主题、方法差异或待验证问题，必须引用至少两篇不同论文的证据；"
        "若材料不支持跨论文洞察，返回空数组。\n\n"
        + json.dumps(prepared, ensure_ascii=False)
    )
    response = _parse_response(model_interface._call(prompt, system=system, max_tokens=3000))
    matrix = _validated_cells(response, prepared, evidence)
    return {
        "papers": prepared,
        "matrix": matrix,
        "insights": _validated_insights(response, evidence),
        "dimensions": DIMENSIONS,
        "comparability_note": (
            "本表中的 verified 仅表示引句存在于所列来源快照，结论语义支持仍需人工核对。"
            "本表用于整理各论文报告内容，不代表实验结果可以直接排名。"
            "只有在任务定义、数据集与划分、预处理、指标定义、硬件及计时范围等条件一致时，"
            "才可对相应指标进行横向比较；缺少任一条件时应标为不可直接比较。"
        ),
    }
