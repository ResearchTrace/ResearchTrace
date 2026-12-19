"""书目信息规范化与身份匹配，不依赖模型生成的引用。"""
from __future__ import annotations

import re
import unicodedata
from urllib.parse import unquote, urlsplit


def normalize_title(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value if isinstance(value, str) else "").casefold().split())


def normalize_doi(value: str) -> str:
    value = unquote(value.strip()) if isinstance(value, str) else ""
    value = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", value, flags=re.I)
    return value.casefold() if re.fullmatch(r"10\.\d{4,9}/[^\s\x00-\x1f]+", value, flags=re.I) else ""


def normalize_arxiv(value: str) -> str:
    value = value.strip() if isinstance(value, str) else ""
    if value.startswith(("https://", "http://")):
        try:
            parsed = urlsplit(value)
            if parsed.hostname not in {"arxiv.org", "www.arxiv.org", "export.arxiv.org"}:
                return ""
        except ValueError:
            return ""
        value = re.sub(r"^/(?:abs|pdf)/", "", parsed.path)
    value = re.sub(r"^arxiv:\s*", "", value, flags=re.I).removesuffix(".pdf")
    value = re.sub(r"v\d+$", "", value)
    return value.casefold() if re.fullmatch(r"(?:\d{4}\.\d{4,5}|[a-zA-Z.-]+(?:\.[A-Z]{2})?/\d{7})", value) else ""


def public_url(value: str) -> str:
    """Reject executable links, embedded credentials and malformed bibliographic URLs."""
    value = value.strip() if isinstance(value, str) else ""
    if not value or any(char.isspace() or ord(char) < 32 for char in value):
        return ""
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
            return ""
        _ = parsed.port
    except ValueError:
        return ""
    return value


def identity_conflict(candidate: dict, doi: str, arxiv_id: str, title: str) -> bool:
    """A shared identifier cannot excuse a conflicting title or second identifier."""
    doi, arxiv_id = normalize_doi(doi), normalize_arxiv(arxiv_id)
    other_doi = normalize_doi(candidate.get("doi"))
    other_arxiv = normalize_arxiv(candidate.get("arxiv_id"))
    shared = bool(doi and doi == other_doi or arxiv_id and arxiv_id == other_arxiv)
    return shared and bool(
        doi and other_doi and doi != other_doi
        or arxiv_id and other_arxiv and arxiv_id != other_arxiv
        or normalize_title(title) and normalize_title(candidate.get("title"))
        and normalize_title(title) != normalize_title(candidate.get("title"))
    )


def same_paper(candidate: dict, doi: str, arxiv_id: str, title: str) -> bool:
    """Never merge conflicting identifiers, titles, or papers sharing only a prefix."""
    doi, arxiv_id = normalize_doi(doi), normalize_arxiv(arxiv_id)
    other_doi = normalize_doi(candidate.get("doi"))
    other_arxiv = normalize_arxiv(candidate.get("arxiv_id"))
    if identity_conflict(candidate, doi, arxiv_id, title):
        return False
    if doi and other_doi and doi != other_doi:
        return False
    if arxiv_id and other_arxiv and arxiv_id != other_arxiv:
        return False
    if doi and doi == other_doi or arxiv_id and arxiv_id == other_arxiv:
        return True
    return bool(normalize_title(title) and normalize_title(title) == normalize_title(candidate.get("title")))
