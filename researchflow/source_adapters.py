"""真实学术题录适配器。来源记录与分类依据随结果保留。"""
from __future__ import annotations

from datetime import date, datetime, timezone
import html
import json
import re
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

from .identity import normalize_arxiv, normalize_doi, public_url
from .journal_rankings import normalize_issn

UA = "ResearchTrace/1.0 (academic literature lookup)"


class LiteratureError(Exception):
    """学术数据源没有提供可用结果，不能用模型补造。"""


def date_bound(value: int | str | None, end: bool = False) -> str | None:
    if value is None:
        return None
    text = str(value)
    if re.fullmatch(r"\d{4}", text):
        text += "-12-31" if end else "-01-01"
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        raise LiteratureError("发表时间范围无效。") from None


def get_json(url: str, params: dict, timeout: int = 18) -> dict:
    request = Request(url + "?" + urlencode(params), headers={"User-Agent": UA, "Accept": "application/json"})
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024:
                raise LiteratureError("数据源响应过大，请缩小检索范围。")
        result = json.loads(raw.decode("utf-8"))
    except HTTPError as exc:
        code = exc.code
        exc.close()
        raise LiteratureError(f"学术数据源返回 HTTP {code}。") from None
    except (URLError, OSError, UnicodeError, json.JSONDecodeError):
        raise LiteratureError("无法取得有效学术题录，请稍后重试。") from None
    if not isinstance(result, dict):
        raise LiteratureError("学术数据源返回格式异常。")
    return result


def text(value) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(html.unescape(re.sub(r"<[^>]*>", " ", value)).split())


def _dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _issns(value) -> str:
    return ";".join(dict.fromkeys(
        issn for entry in _list(value) if isinstance(entry, str) and (issn := normalize_issn(entry))
    ))


def _publication_date(value) -> str:
    if not isinstance(value, str):
        return ""
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return ""


def _crossref_date(work: dict) -> tuple[str, str]:
    for key in ("published", "issued"):
        parts = _list(_dict(work.get(key)).get("date-parts"))
        parts = _list(parts[0])[:3] if parts else []
        if not parts or any(type(part) is not int for part in parts):
            continue
        try:
            date(parts[0], parts[1] if len(parts) > 1 else 1, parts[2] if len(parts) > 2 else 1)
        except ValueError:
            continue
        return str(parts[0]), "-".join(str(part) if index == 0 else f"{part:02d}" for index, part in enumerate(parts))
    return "", ""


def _count(value) -> int | None:
    return value if type(value) is int and value >= 0 else None


def _abstract(inverted) -> str:
    if not isinstance(inverted, dict):
        return ""
    positions = []
    for word, offsets in inverted.items():
        if not isinstance(word, str) or not isinstance(offsets, list):
            continue
        positions.extend((offset, word) for offset in offsets if type(offset) is int and 0 <= offset < 100000)
    return " ".join(word for _, word in sorted(positions))[:40000]


def _direct_pdf_url(locations: list[dict]) -> str:
    """Return an explicitly reported PDF URL, without guessing from a landing page."""
    for location in locations:
        if not isinstance(location, dict):
            continue
        candidate = public_url(location.get("pdf_url") or "")
        if candidate:
            return candidate
    return ""


def _openalex_oa_locations(work: dict, best_oa: dict) -> list[dict]:
    """Collect the best OA location and remaining locations explicitly marked OA."""
    locations = [best_oa] if best_oa else []
    for location in _list(work.get("locations")):
        if not isinstance(location, dict) or location.get("is_oa") is not True:
            continue
        if location not in locations:
            locations.append(location)
    return locations


def _arxiv_pdf_url(arxiv_id: str) -> str:
    """Build the canonical PDF URL only after an official arXiv landing was identified."""
    return public_url("https://arxiv.org/pdf/" + arxiv_id) if arxiv_id else ""


def _landing_url(locations: list[dict]) -> str:
    """Return a source-provided open-access landing page for manual fallback."""
    for location in locations:
        if not isinstance(location, dict):
            continue
        candidate = public_url(location.get("landing_page_url") or "")
        if candidate:
            return candidate
    return ""


def _crossref_has_open_license(work: dict) -> bool:
    """Treat Crossref links as open only when a recognized CC license is recorded."""
    for entry in _list(work.get("license")):
        if not isinstance(entry, dict):
            continue
        url = public_url(entry.get("URL") or "")
        host = urlsplit(url).hostname if url else None
        if host in {"creativecommons.org", "www.creativecommons.org"} and "/licenses/" in urlsplit(url).path:
            return True
    return False


def _crossref_pdf_url(work: dict) -> str:
    """Use only Crossref links explicitly marked or named as PDF."""
    for link in _list(work.get("link")):
        if not isinstance(link, dict):
            continue
        url = public_url(link.get("URL") or "")
        if not url:
            continue
        content_type = str(link.get("content-type") or "").casefold()
        intended = str(link.get("intended-application") or "").casefold()
        path = urlsplit(url).path.casefold()
        if path.endswith(".pdf") and (content_type in {"application/pdf", "application/octet-stream"} or intended == "text-mining"):
            return url
    return ""


def _type(raw: str, venue_type: str, title: str) -> tuple[str, str]:
    mapping = {
        "review": "综述论文", "journal-article": "期刊论文", "proceedings-article": "会议论文",
        "preprint": "预印本", "dissertation": "学位论文", "book-chapter": "书籍章节",
        "report": "研究报告", "dataset": "数据集论文",
    }
    if raw in mapping:
        return mapping[raw], "数据源类型字段"
    if raw == "article" and venue_type in {"journal", "conference"}:
        return ("期刊论文" if venue_type == "journal" else "会议论文"), "数据源刊会类型字段"
    return "类型未提供", "数据源未提供可明确映射的类型"


def _record(item: dict, record_id: str, record_url: str, raw_type: str, basis: str) -> dict:
    item["source_record_id"] = record_id
    item["source_record_url"] = record_url
    item["type_basis"] = basis
    item["provenance_json"] = json.dumps({
        "provider": item["source"], "record_id": record_id, "record_url": record_url,
        "raw_type": raw_type, "type_basis": basis, "publication_date": item.get("publication_date", ""),
        "venue_type": item.get("venue_type", ""), "subtype": item.get("subtype", ""),
        "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "title": item["title"], "doi": item.get("doi", ""), "arxiv_id": item.get("arxiv_id", ""),
    }, ensure_ascii=False)
    return item


def search_openalex(query, year_from, year_to, sort="relevance", limit=20, paper_type="全部类型", journal="") -> list[dict]:
    filters = []
    if start := date_bound(year_from):
        filters.append("from_publication_date:" + start)
    if end := date_bound(year_to, True):
        filters.append("to_publication_date:" + end)
    type_filter = {"综述论文": "type:review", "期刊论文": "type:article,primary_location.source.type:journal",
                   "会议论文": "primary_location.source.type:conference", "预印本": "type:preprint",
                   "学位论文": "type:dissertation"}.get(paper_type)
    if type_filter:
        filters.append(type_filter)
    params = {"search": query, "per-page": min(50, limit)}
    if journal:
        sources = get_json('https://api.openalex.org/sources', {'search': journal, 'per-page': 5})
        matches = _list(sources.get("results"))
        source_ids = [entry["id"].rsplit("/", 1)[-1] for entry in matches
                      if isinstance(entry, dict) and entry.get("type") == "journal"
                      and isinstance(entry.get("id"), str) and re.fullmatch(r"https://openalex\.org/S\d+", entry["id"])]
        if not source_ids:
            return []
        filters.append('primary_location.source.id:'+'|'.join(source_ids))
    if filters:
        params["filter"] = ",".join(filters)
    if sort == "published":
        params["sort"] = "publication_date:desc"
    data = get_json("https://api.openalex.org/works", params)
    works = data.get("results")
    if not isinstance(works, list):
        raise LiteratureError("OpenAlex 没有返回有效题录列表。")
    result = []
    for work in works:
        if not isinstance(work, dict):
            continue
        title = text(work.get("display_name"))
        record_id = work.get("id")
        if not title or not isinstance(record_id, str) or not re.fullmatch(r"https://openalex\.org/W\d+", record_id):
            continue
        doi = normalize_doi(work.get("doi") or "")
        if work.get("doi") and not doi:
            continue
        primary = _dict(work.get("primary_location"))
        venue = _dict(primary.get("source"))
        if journal and venue.get("type") != "journal":
            continue
        oa = _dict(work.get("best_oa_location"))
        locations = [oa, primary] + [loc for loc in _list(work.get("locations")) if isinstance(loc, dict)]
        arxiv_id = next((normalize_arxiv(loc.get("landing_page_url") or "") for loc in locations
                         if normalize_arxiv(loc.get("landing_page_url") or "")), "")
        raw_type = text(work.get("type"))
        venue_type = text(venue.get("type"))
        paper_kind, basis = _type(raw_type, venue_type, title)
        landing = public_url(primary.get("landing_page_url") or "")
        oa_locations = _openalex_oa_locations(work, oa)
        pdf = _arxiv_pdf_url(arxiv_id) or _direct_pdf_url(oa_locations)
        oa_landing = "https://arxiv.org/abs/" + arxiv_id if arxiv_id else _landing_url(oa_locations)
        open_access = _dict(work.get("open_access"))
        if not oa_landing and open_access.get("is_oa") is True:
            oa_landing = public_url(open_access.get("oa_url") or "")

        authors = [text(_dict(entry.get("author")).get("display_name"))
                   for entry in _list(work.get("authorships")) if isinstance(entry, dict)]
        year = work.get("publication_year")
        item = dict(title=title, title_zh="", authors=", ".join(filter(None, authors)),
                    year=str(year) if type(year) is int and 1 <= year <= 9999 else "", venue=text(venue.get("display_name")),
                    abstract=_abstract(work.get("abstract_inverted_index")), doi=doi, arxiv_id=arxiv_id,
                    url="https://doi.org/" + doi if doi else landing or record_id,
                    open_access_url=pdf, open_access_landing_url=oa_landing,
                    is_open_access=int(bool(pdf)), cited_by=_count(work.get("cited_by_count")),
                    paper_type=paper_kind, source="OpenAlex", publication_date=_publication_date(work.get("publication_date")),
                    venue_type=venue_type, issn=_issns(venue.get("issn")))
        result.append(_record(item, record_id, "https://api.openalex.org/works/" + record_id.rsplit("/", 1)[-1], raw_type, basis))
    return result


def search_crossref(query, year_from, year_to, limit=20, paper_type="全部类型", sort="relevance", journal="") -> list[dict]:
    params = {"query": query, "rows": min(50, limit)}
    if journal:
        params["query.container-title"] = journal
    filters = []
    if start := date_bound(year_from):
        filters.append("from-pub-date:" + start)
    if end := date_bound(year_to, True):
        filters.append("until-pub-date:" + end)
    type_filter = {"期刊论文": "journal-article", "会议论文": "proceedings-article",
                   "预印本": "posted-content", "学位论文": "dissertation"}.get(paper_type)
    if journal:
        if type_filter and type_filter != "journal-article":
            return []
        type_filter = "journal-article"
    if type_filter:
        filters.append("type:" + type_filter)
    if paper_type == "综述论文":
        # Crossref has no dedicated review work type. Title clues are explicitly labeled.
        params["query.title"] = "review survey"
    if filters:
        params["filter"] = ",".join(filters)
    if sort == "published":
        params.update(sort="published", order="desc")
    data = get_json("https://api.crossref.org/works", params)
    works = _dict(data.get("message")).get("items")
    if not isinstance(works, list):
        raise LiteratureError("Crossref 没有返回有效题录列表。")
    result = []
    for work in works:
        if not isinstance(work, dict):
            continue
        titles = work.get("title") or []
        title = text(titles[0]) if isinstance(titles, list) and titles else ""
        doi = normalize_doi(work.get("DOI") or "")
        if not title or not doi:
            continue
        year, pub_date = _crossref_date(work)
        raw_type = text(work.get("type"))
        subtype = text(work.get("subtype"))
        if journal and raw_type != "journal-article":
            continue
        kind_type = "preprint" if raw_type == "posted-content" and subtype == "preprint" else raw_type
        paper_kind, basis = _type(kind_type, "", title)
        if raw_type == "journal-article" and re.search(r"\b(review|survey|systematic review|meta-analysis)\b|综述", title, re.I):
            paper_kind, basis = "综述论文", "题名关键词提示，尚需核对全文；发表类型来自 journal-article"
        venues = _list(work.get("container-title"))
        links = _list(work.get("link"))
        pdf = _crossref_pdf_url(work) if _crossref_has_open_license(work) else ""
        link_url = next((public_url(link.get("URL") or "") for link in links
                         if isinstance(link, dict) and public_url(link.get("URL") or "")
                         and not urlsplit(public_url(link.get("URL") or "")).path.casefold().endswith(".pdf")), "")
        authors = [" ".join(filter(None, (text(author.get("given")), text(author.get("family")))))
                   for author in _list(work.get("author")) if isinstance(author, dict)]
        item = dict(title=title, title_zh="", authors=", ".join(filter(None, authors)), year=year,
                    venue=text(venues[0]) if isinstance(venues, list) and venues else "", abstract=text(work.get("abstract")),
                    doi=doi, arxiv_id="", url=link_url or "https://doi.org/" + doi,
                    open_access_url=pdf, open_access_landing_url=link_url if link_url and link_url != pdf else "",
                    is_open_access=int(bool(pdf and _crossref_has_open_license(work))), cited_by=_count(work.get("is-referenced-by-count")), paper_type=paper_kind,
                    source="Crossref", publication_date=pub_date, subtype=subtype,
                    venue_type="journal" if raw_type == "journal-article" else "conference" if raw_type == "proceedings-article" else "",
                    issn=_issns(work.get("ISSN")))
        result.append(_record(item, doi, "https://api.crossref.org/works/" + quote(doi, safe="/"), raw_type, basis))
    return result
