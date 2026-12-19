"""科研证据溯源：本地原文检索与引用片段核验。

原则：
- 所有检索都基于真实已提取的 PDF 段落，不虚构论文、DOI、页码、数据或引句。
- 找到相同文字不能直接认定结论正确，只说明“原文中存在该片段”；
  上下文、实验条件和指标含义仍需人工或 AI 进一步核验。
"""
from __future__ import annotations

from . import db


def normalize(text: str) -> str:
    """归一化文本：去首尾空白、压缩空白、转小写，便于稳定比对。"""
    return " ".join((text or "").split()).strip().lower()


def _tokens(query: str) -> list[str]:
    return [tok for tok in normalize(query).split() if tok]


def find_matches(paper_id: int, query: str, limit: int = 8) -> list[dict]:
    """基于关键词在段落中检索，返回命中片段及页码、段落编号。

    明确定位为“原文检索”，不是 AI 语义理解。
    """
    paragraphs = db.get_paragraphs(paper_id)
    if not paragraphs:
        return []
    tokens = _tokens(query)
    if not tokens:
        return []

    scored: list[tuple[int, dict]] = []
    for para in paragraphs:
        text = normalize(para["text"])
        if not text:
            continue
        score = sum(1 for tok in tokens if tok in text)
        if score > 0:
            scored.append((score, para))
    scored.sort(key=lambda item: (-item[0], item[1]["para_index"]))
    return [
        {
            "page_number": para["page_number"],
            "para_index": para["para_index"],
            "text": para["text"],
            "score": score,
        }
        for score, para in scored[:limit]
    ]


def verify_snippet(paper_id: int, snippet: str) -> dict:
    """核验一段引用文字是否真实存在于论文原文中。

    返回:
        {
            "normalized": str,
            "matches": [{page_number, para_index, text}, ...],
            "status": "原文支持" | "证据不足",
        }
    """
    target = normalize(snippet)
    paragraphs = db.get_paragraphs(paper_id)
    matches = []
    if target:
        for para in paragraphs:
            if target and target in normalize(para["text"]):
                matches.append(
                    {
                        "page_number": para["page_number"],
                        "para_index": para["para_index"],
                        "text": para["text"],
                    }
                )
    status = "原文支持" if matches else "证据不足"
    return {"normalized": target, "matches": matches, "status": status}


def answer_local(paper_id: int, question: str, limit: int = 5) -> dict:
    """用本地原文检索回答一个问题，返回答案与证据。

    明确标注为“本地原文检索（非 AI 回答）”。找不到时返回证据不足。
    """
    matches = find_matches(paper_id, question, limit=limit)
    if matches:
        answer = (
            "本地原文检索命中以下段落，可作为证据参考（仍需结合上下文核验）：\n"
            + "\n".join(
                f"- 第 {m['page_number']} 页 · 段落 {m['para_index']}：{m['text'][:160]}"
                for m in matches
            )
        )
        status = "原文支持"
    else:
        answer = "当前文献未在原文中找到足够信息来直接回答该问题。"
        status = "证据不足"
    return {"answer": answer, "matches": matches, "status": status}
