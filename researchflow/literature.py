"""智能文献发现业务层。

数据源：OpenAlex（主，免费、无 API Key 也可访问）与 Crossref（备用）。
所有结果都来自真实联网检索，不做任何虚构。缺失字段统一为空或“未提供”。
"""
from __future__ import annotations

import hashlib
import json
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from . import db, model_interface
from .pdf import extract_pdf_document, sanitize_filename

from .identity import identity_conflict, normalize_arxiv, normalize_doi, normalize_title, public_url, same_paper
from .source_adapters import LiteratureError, get_json as _get_json, search_crossref, search_openalex

UA = "ResearchTrace/1.0 (academic literature lookup)"
MAX_PDF_BYTES = 64 * 1024 * 1024


def _requires_source(item: dict) -> bool:
    return bool(item.get("source") in ("OpenAlex", "Crossref")
                or item.get("source_record_id") or item.get("source_record_url")
                or item.get("provenance_json") not in (None, "", "{}"))


def validate_candidate(item: dict, *, require_source: bool = False) -> dict:
    """Enforce identity consistency. A source record is provenance, not proof of all claims."""
    if not isinstance(item, dict) or not isinstance(item.get("title"), str) or not item["title"].strip():
        raise LiteratureError("文献缺少真实题名，已停止处理。")
    result = dict(item)
    result["title"] = item["title"].strip()
    for key, normalize in (("doi", normalize_doi), ("arxiv_id", normalize_arxiv)):
        raw = item.get(key)
        raw = "" if raw is None else raw
        if not isinstance(raw, str):
            raise LiteratureError("文献标识符格式异常，已停止处理。")
        value = normalize(raw)
        if raw and not value:
            raise LiteratureError("文献标识符无法解析，请核对来源。")
        result[key] = value
    url = public_url(item.get("url") or "")
    parsed = urllib.parse.urlsplit(url)
    if parsed.hostname in {"doi.org", "dx.doi.org"}:
        link_doi = normalize_doi(url)
        if result["doi"] and link_doi != result["doi"]:
            raise LiteratureError("DOI 与原文链接冲突，已停止处理。")
    link_arxiv = normalize_arxiv(url)
    if result["arxiv_id"] and link_arxiv and result["arxiv_id"] != link_arxiv:
        raise LiteratureError("预印本编号与原文链接冲突，已停止处理。")
    result["url"] = url
    result["open_access_url"] = public_url(item.get("open_access_url") or "")
    if require_source:
        try:
            record = json.loads(item.get("provenance_json") or "{}")
        except (TypeError, json.JSONDecodeError):
            record = {}
        if not isinstance(record, dict) or record.get("provider") != item.get("source") or not public_url(record.get("record_url")):
            raise LiteratureError("缺少可复核的学术数据源记录，已停止处理。")
        if any(not isinstance(record.get(key), str) for key in ("title", "doi", "arxiv_id", "record_id", "record_url")):
            raise LiteratureError("学术来源快照不完整或格式异常，已停止处理。")
        if normalize_title(record["title"]) != normalize_title(result["title"]):
            raise LiteratureError("当前文献与来源记录不一致，已停止处理。")
        for key, normalize in (("doi", normalize_doi), ("arxiv_id", normalize_arxiv)):
            snapshot_id = normalize(record[key])
            if record[key] and not snapshot_id or snapshot_id != result[key]:
                raise LiteratureError("当前文献与来源记录不一致，已停止处理。")
        provider = record.get("provider")
        if provider == "Crossref":
            valid = normalize_doi(record.get("record_id") or "") == result["doi"] and bool(result["doi"])
            valid = valid and record["record_url"] == "https://api.crossref.org/works/" + urllib.parse.quote(result["doi"], safe="/")
        elif provider == "OpenAlex":
            record_id = record.get("record_id") or ""
            valid = bool(re.fullmatch(r"https://openalex\.org/W\d+", record_id))
            valid = valid and record["record_url"] == "https://api.openalex.org/works/" + record_id.rsplit("/", 1)[-1]
        else:
            valid = False
        if not valid:
            raise LiteratureError("学术来源记录或标识符异常，已停止处理。")
    return result


def search(query: str, year_from: int | str | None = None, year_to: int | str | None = None,
           sort: str = "relevance", limit: int = 20, paper_type: str = "全部类型", journal: str = "",
           open_access_only: bool = False) -> list[dict]:
    """Only return source-backed candidates; never ask the model to fill missing papers."""
    if not query.strip():
        return []
    errors = []
    open_access_results: list[dict] = []
    open_access_seen: set[str] = set()
    for provider in (search_openalex, search_crossref):
        try:
            items = provider(query, year_from, year_to, sort=sort, limit=limit, paper_type=paper_type, journal=journal)
        except LiteratureError as exc:
            errors.append(str(exc))
            continue
        accepted, seen = [], set()
        for item in items:
            try:
                candidate = validate_candidate(item, require_source=True)
            except LiteratureError:
                continue
            if paper_type != "全部类型" and candidate.get("paper_type") != paper_type:
                continue
            if open_access_only and not (candidate.get("is_open_access") and candidate.get("open_access_url")):
                continue
            if journal and (candidate.get("venue_type") != "journal"
                            or normalize_title(journal) not in normalize_title(candidate.get("venue"))):
                continue
            key = candidate["doi"] or candidate["arxiv_id"] or normalize_title(candidate["title"])
            if key in seen:
                continue
            seen.add(key)
            accepted.append(candidate)
        if accepted and not open_access_only:
            return accepted[:limit]
        for candidate in accepted:
            key = candidate["doi"] or candidate["arxiv_id"] or normalize_title(candidate["title"])
            if key not in open_access_seen:
                open_access_seen.add(key)
                open_access_results.append(candidate)
        if open_access_only and len(open_access_results) >= limit:
            return open_access_results[:limit]
    if open_access_only:
        return open_access_results[:limit]
    if len(errors) == 2:
        raise LiteratureError("学术检索源暂不可用。" + "；".join(errors))
    return []


def local_relevance(item: dict, keywords: list[str]) -> tuple[int, str]:
    """本地关键词匹配度，明确作为非 AI 相关性依据。"""
    haystack = normalize_title(item.get("title", "")) + " " + normalize_title(item.get("abstract", ""))
    hits = [kw for kw in keywords if normalize_title(kw) in haystack]
    score = len(hits)
    reason = (
        f"本地关键词匹配 {score} 项：{', '.join(hits[:5])}" if hits
        else "本地关键词未命中，仅按数据源排序展示"
    )
    return score, reason


def detect_pdf_metadata(pdf_path: str) -> dict:
    """从 PDF 元数据与首页文本尽力识别标题、作者、年份，供用户手动修正。"""
    import pymupdf

    meta = {"title": "", "authors": "", "year": ""}
    try:
        doc = pymupdf.open(pdf_path)
        md = doc.metadata or {}
        meta["title"] = (md.get("title") or "").strip()
        meta["authors"] = (md.get("author") or "").strip()
        text = ""
        if doc.page_count > 0:
            text = doc.load_page(0).get_text("text") or ""
        year_match = re.search(r"(19|20)\d{2}", text)
        if year_match:
            meta["year"] = year_match.group(0)
        doc.close()
    except Exception:  # noqa: BLE001
        pass
    return meta


def _pdf_digest(pdf_path: str | Path) -> str:
    """Check size, file signature and the PDF parser before accepting a file."""
    import pymupdf

    path = Path(pdf_path)
    try:
        if path.stat().st_size > MAX_PDF_BYTES:
            raise LiteratureError("PDF 超过 64 MiB 大小上限。")
        digest, data, total = hashlib.sha256(), bytearray(), 0
        with path.open("rb") as handle:
            if handle.read(5) != b"%PDF-":
                raise LiteratureError("下载或导入的文件不是有效 PDF。")
            handle.seek(0)
            for chunk in iter(lambda: handle.read(65536), b""):
                total += len(chunk)
                if total > MAX_PDF_BYTES:
                    raise LiteratureError("PDF 超过 64 MiB 大小上限。")
                digest.update(chunk)
                data.extend(chunk)
        with pymupdf.open(stream=data, filetype="pdf") as document:
            if not document.is_pdf or document.page_count < 1 or document.needs_pass:
                raise LiteratureError("PDF 无法读取、没有页面或需要密码。")
        return "sha256-" + digest.hexdigest()
    except LiteratureError:
        raise
    except Exception as exc:
        raise LiteratureError(f"PDF 校验失败：{exc}") from exc


def _matching_hash(left: str, right: str) -> bool:
    # Accept the two historical truncated SHA-256 formats when checking existing rows.
    pattern = r"sha256-(?:[0-9a-f]{12}|[0-9a-f]{16}|[0-9a-f]{64})"
    if not isinstance(left, str) or not isinstance(right, str):
        return False
    return bool(re.fullmatch(pattern, left) and re.fullmatch(pattern, right)
                and (left.startswith(right) or right.startswith(left)))


def download_pdf(url: str, dest_dir: str | Path, filename: str | None = None) -> tuple[Path, str]:
    """Download into a fresh directory, without replacing any existing file."""
    if not public_url(url):
        raise LiteratureError("PDF 下载链接无效。")
    root = Path(dest_dir)
    root.mkdir(parents=True, exist_ok=True)
    download_dir = Path(tempfile.mkdtemp(prefix="pdf-", dir=root))
    name = sanitize_filename(filename or "paper.pdf")
    if name in {".", ".."}:
        name = "paper.pdf"
    target = download_dir / name
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp, target.open("xb") as handle:
            total = 0
            while chunk := resp.read(min(65536, MAX_PDF_BYTES + 1 - total)):
                total += len(chunk)
                if total > MAX_PDF_BYTES:
                    raise LiteratureError("PDF 超过 64 MiB 大小上限。")
                handle.write(chunk)
        return target, _pdf_digest(target)
    except Exception as exc:
        target.unlink(missing_ok=True)
        download_dir.rmdir()
        if isinstance(exc, LiteratureError):
            raise
        raise LiteratureError(f"下载 PDF 失败：{exc}") from exc


def import_to_library(project_id: int, item: dict, pdf_path: str | None = None,
                      pdf_hash: str | None = None) -> tuple[dict, bool]:
    """Import into the requested project, rejecting identity and PDF conflicts."""
    if not isinstance(item, dict):
        raise LiteratureError("文献记录格式异常。")
    item = validate_candidate(item, require_source=_requires_source(item))
    doi, arxiv_id, title = item["doi"], item["arxiv_id"], item["title"]
    digest = _pdf_digest(pdf_path) if pdf_path else ""
    if pdf_hash and (not digest or not _matching_hash(pdf_hash, digest)):
        raise LiteratureError("PDF 文件与提供的哈希不一致，未导入。")

    # Check shared identifiers and file hashes across projects, but only reuse a target-project row.
    papers = db.list_papers()
    for paper in papers:
        if identity_conflict(paper, doi, arxiv_id, title):
            raise LiteratureError("已有相同标识符的文献与当前题名或另一标识符冲突，请人工核对。")
        if digest and _matching_hash(paper.get("pdf_hash"), digest) and not same_paper(paper, doi, arxiv_id, title):
            raise LiteratureError("同一 PDF 文件关联了冲突的书目信息，请人工核对，未导入。")
    existing = db.find_paper_by_identifiers(doi, arxiv_id, title, project_id=project_id)
    if existing and not pdf_path:
        if item.get("provenance_json") and existing.get("provenance_json") in (None, "", "{}"):
            db.update_paper(existing["id"], provenance_json=item["provenance_json"])
            existing["provenance_json"] = item["provenance_json"]
        return existing, False
    if existing and existing.get("pdf_hash") and not _matching_hash(existing["pdf_hash"], digest):
        raise LiteratureError("已有文献关联了不同版本的 PDF，请人工核对，未替换原文件。")
    if existing and existing.get("pdf_path") and Path(existing["pdf_path"]).is_file():
        if _pdf_digest(existing["pdf_path"]) != digest:
            raise LiteratureError("已有文献关联了不同版本的 PDF，请人工核对，未替换原文件。")
        if existing.get("pdf_hash") and existing.get("provenance_json") not in (None, "", "{}"):
            return existing, False

    document = None
    if pdf_path:
        try:
            document = extract_pdf_document(pdf_path)
        except Exception as exc:
            raise LiteratureError(f"解析导入的 PDF 失败：{exc}") from exc
        if _pdf_digest(pdf_path) != digest:
            raise LiteratureError("PDF 在解析期间发生变化，未导入。")
    if existing:
        db.attach_paper_pdf(existing["id"], str(pdf_path), digest, document,
                            provenance_json=item.get("provenance_json") if not existing.get("provenance_json") or existing.get("provenance_json") == "{}" else None)
        return db.get_paper(existing["id"]), False

    count = item.get("cited_by")
    paper_id = db.create_paper(
        project_id=project_id, title=title, authors=item.get("authors") or "", year=item.get("year") or "",
        source=item.get("venue") or "", doi=doi, abstract=item.get("abstract") or "",
        pdf_path=str(pdf_path) if pdf_path else "", page_count=document["page_count"] if document else 0,
        status="待阅读", arxiv_id=arxiv_id, cited_by=count if type(count) is int and count >= 0 else None,
        open_access_url=item.get("open_access_url") or "", paper_type=item.get("paper_type") or "",
        pdf_hash=digest, provenance_json=item.get("provenance_json") or "{}", issn=item.get("issn") or "",
        document=document,
    )
    return db.get_paper(paper_id), True


def recommend_top(items: list[dict], context: str, top_n: int = 5) -> list[dict]:
    """AI 智能推荐：只从真实候选文献中选择，不生成新参考文献。"""
    if not items:
        return []
    if not model_interface.is_model_configured():
        raise LiteratureError("AI 服务暂未就绪，请重新打开应用后再试。")
    candidates = [
        {"index": i, "title": it.get("title", ""), "year": it.get("year", ""),
         "abstract": it.get("abstract", "")}
        for i, it in enumerate(items)
    ]
    recs = model_interface.recommend_top(candidates, context, top_n)
    result = []
    for rec in recs:
        idx = rec.get("index")
        if type(idx) is int and 0 <= idx < len(items) and not any(it.get('candidate_index') == idx for it in result):
            item = dict(items[idx])
            item["recommend_type"] = rec["type"]
            item["recommend_reason"] = rec["reason"]
            item['candidate_index'] = idx
            result.append(item)
    return result
