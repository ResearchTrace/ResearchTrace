"""PDF 文本分页提取。

使用 PyMuPDF 提取每一页文本，保留原始页码，
为后续 AI 精读、划词定位和证据溯源提供稳定基础。
"""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

import pymupdf


class PdfError(Exception):
    """PDF 处理失败时抛出。"""


def pdf_file_version(pdf_path: str | Path) -> str:
    """生成稳定的文件版本标识，用于证据溯源区分不同版本的 PDF。"""
    pdf_path = Path(pdf_path)
    digest = hashlib.sha256()
    with open(pdf_path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return f"sha256-{digest.hexdigest()[:12]}"


def split_paragraphs(text: str, max_chars: int = 420) -> list[str]:
    """把一页文本拆成结构化段落，尽量在句子边界处断句。

    返回段落文本列表（已去除首尾空白，丢弃空段）。
    """
    if not text:
        return []
    lines = [line.strip() for line in text.splitlines()]
    paragraphs: list[str] = []
    buffer: list[str] = []
    buffer_len = 0

    def flush() -> None:
        nonlocal buffer, buffer_len
        if buffer:
            joined = " ".join(buffer).strip()
            if joined:
                paragraphs.append(joined)
            buffer = []
            buffer_len = 0

    for line in lines:
        if not line:
            flush()
            continue
        sentence_break = line.endswith(("。", "！", "？", "；", ".", "!", "?", ";"))
        if buffer_len + len(line) > max_chars and buffer:
            flush()
        buffer.append(line)
        buffer_len += len(line)
        if sentence_break or buffer_len >= max_chars:
            flush()
    flush()
    return paragraphs


def sanitize_filename(name: str) -> str:
    """把用户上传的文件名清洗成安全、可读的存储名。"""
    name = Path(name).name
    name = re.sub(r"[\\/:*?\"<>|]", "_", name)
    return name[:120] or "paper.pdf"


def extract_pdf_pages(pdf_path: str | Path) -> dict:
    """提取 PDF 每一页的文本。

    返回:
        {
            "page_count": int,
            "pages": [{"page_number": int, "page_text": str}, ...],
            "total_chars": int,
        }
    """
    pdf_path = Path(pdf_path)
    if not pdf_path.exists():
        raise PdfError("PDF 文件不存在")

    try:
        doc = pymupdf.open(pdf_path)
    except Exception as exc:  # noqa: BLE001 - 统一转成 PdfError 供界面展示
        raise PdfError(f"无法打开 PDF：{exc}") from exc

    try:
        if doc.is_encrypted:
            if not doc.needs_pass:
                # 无需密码但标记加密，仍尝试读取
                pass
            else:
                raise PdfError("该 PDF 已加密，需要密码才能读取")

        if doc.page_count == 0:
            raise PdfError("PDF 为空，没有任何页面")

        pages: list[dict] = []
        total = 0
        for index in range(doc.page_count):
            page = doc.load_page(index)
            text = page.get_text("text") or ""
            pages.append({"page_number": index + 1, "page_text": text.strip()})
            total += len(text)

        return {"page_count": doc.page_count, "pages": pages, "total_chars": total}
    finally:
        doc.close()


def extract_pdf_document(pdf_path: str | Path) -> dict:
    """提取 PDF 全文，并额外拆分结构化段落。

    返回:
        {
            "page_count": int,
            "pages": [
                {
                    "page_number": int,
                    "page_text": str,
                    "paragraphs": [{"para_index": int, "text": str}, ...],
                },
                ...
            ],
            "total_chars": int,
        }
    段落编号按全文顺序从 1 递增，便于证据溯源与批注定位。
    """
    base = extract_pdf_pages(pdf_path)
    paragraph_index = 0
    for page in base["pages"]:
        paras = []
        for text in split_paragraphs(page["page_text"]):
            paragraph_index += 1
            paras.append({"para_index": paragraph_index, "text": text})
        page["paragraphs"] = paras
    return base
