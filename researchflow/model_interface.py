"""统一模型调用接口，使用本机加密保存的华龙配置。"""
from __future__ import annotations

import json

from datetime import datetime

import streamlit as st

from .hualong import ModelServiceError, chat_completion, configuration_signature, validate_configuration


class ModelNotConfigured(ModelServiceError):
    """尚未填好华龙密钥、请求地址或模型。"""


def _api_key() -> str:
    return str(st.session_state.get("hualong_api_key") or "").strip()


def _model_id() -> str:
    return str(st.session_state.get("hualong_model_id") or "").strip()


def _endpoint() -> str:
    return str(st.session_state.get("hualong_endpoint") or "").strip()


def is_model_configured() -> bool:
    try:
        validate_configuration(_api_key(), _endpoint(), _model_id())
        return True
    except ModelServiceError:
        return False


def status_message() -> str:
    if st.session_state.get("hualong_notice"):
        return st.session_state["hualong_notice"]
    if not _api_key():
        return "本机模型配置暂未加载，请重新打开应用。"
    if not _endpoint():
        return "本机模型请求地址未就绪。"
    if not _model_id():
        return "本机模型 ID 未就绪。"
    try:
        validate_configuration(_api_key(), _endpoint(), _model_id())
    except ModelServiceError as exc:
        return str(exc)
    if st.session_state.get("hualong_last_error"):
        return st.session_state["hualong_last_error"]
    return "华龙模型已配置。"


def _require_model() -> tuple[str, str]:
    if not is_model_configured():
        raise ModelNotConfigured(status_message())
    return _api_key(), _model_id()


def _call(prompt: str, system: str | None = None, max_tokens: int = 900) -> str:
    key, model = _require_model()
    endpoint = _endpoint()
    try:
        answer = chat_completion(
            api_key=key, endpoint=endpoint, model=model, prompt=prompt,
            system=system, max_tokens=max_tokens,
        )
    except ModelServiceError as exc:
        st.session_state.pop("hualong_verified_for", None)
        st.session_state.pop("hualong_verified_at", None)
        st.session_state["hualong_last_error"] = str(exc)
        raise
    st.session_state["hualong_verified_for"] = configuration_signature(key, endpoint, model)
    st.session_state["hualong_verified_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    st.session_state.pop("hualong_last_error", None)
    return answer


def generate_reading_card(paper_meta: dict, text: str) -> dict:
    """根据真实论文文本生成结构化阅读卡片（仅在模型已配置时调用）。

    英文标题保留原文，中文标题由模型单独翻译，避免把英文标题错误翻译成中文。
    """
    system = (
        "你是严谨的科研助手。只能依据用户提供的论文原文进行归纳，"
        "禁止编造论文、作者、DOI、页码、实验数据或原文引句。"
        "无法从原文确认的字段填写“原文未提供”。英文标题必须保留用户提供的原文，不要翻译。"
    )
    prompt = (
        f"论文英文原始标题：{paper_meta.get('title', '')}。"
        f"作者：{paper_meta.get('authors', '')}，年份：{paper_meta.get('year', '')}，"
        f"来源：{paper_meta.get('source', '')}。\n\n"
        f"论文原文如下：\n{text[:8000]}\n\n"
        "请按以下字段输出，每行“字段名：内容”，字段名固定为：\n"
        "中文标题、研究背景、研究目的、核心科学问题、主要创新点、"
        "研究方法与技术路线、实验设计、使用的数据集与评价指标、实验结果、"
        "论文局限性、复现条件、对当前科研项目的参考价值。"
    )
    raw = _call(prompt, system=system, max_tokens=2000)
    card = {
        "英文标题": paper_meta.get("title", ""),
        "中文标题": "",
        "研究背景": "",
        "研究目的": "",
        "核心科学问题": "",
        "主要创新点": "",
        "研究方法与技术路线": "",
        "实验设计": "",
        "使用的数据集与评价指标": "",
        "实验结果": "",
        "论文局限性": "",
        "复现条件": "",
        "对当前科研项目的参考价值": "",
    }
    for line in raw.splitlines():
        line = line.strip()
        if not line or "：" not in line and ":" not in line:
            continue
        sep = "：" if "：" in line else ":"
        key, _, value = line.partition(sep)
        key = key.strip()
        if key in card:
            card[key] = value.strip()
    return card


def expand_keywords(need: str) -> dict:
    """将科研需求整理为英文检索式和中英文关键词。仅在用户主动请求时调用。"""
    system = (
        "你是科研检索助手。只输出严格 JSON，格式为 "
        "{\"zh\":[\"中文关键词\"],\"en\":[\"英文检索式\",\"可选英文同义词\"]}。"
        "en 的第一项是可直接提交学术数据库的简洁英文检索式，通常为 3–12 个单词，"
        "保留用户明确的研究对象、方法或条件及专业缩写，不添加用户没有要求的限制。"
        "避免在第一项重复堆叠同义词。其余项最多提供 3 个英文相关词组。"
        "zh 提供对应中文关键词。所有数组元素必须为非空字符串。"
        "只生成检索词，不生成论文题名、作者、DOI、参考文献或解释文字。"
    )
    raw = _call(need, system=system, max_tokens=600)
    try:
        data = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return {"zh": [], "en": []}
    if not isinstance(data, dict):
        return {"zh": [], "en": []}

    def terms(value) -> list[str]:
        if not isinstance(value, list):
            return []
        accepted = []
        for item in value:
            if not isinstance(item, str):
                continue
            text = " ".join(item.split())
            if text and len(text) <= 300 and text.casefold() not in {term.casefold() for term in accepted}:
                accepted.append(text)
            if len(accepted) >= 8:
                break
        return accepted

    en = [term for term in terms(data.get("en"))
          if any("a" <= char.lower() <= "z" for char in term)
          and not any("\u3400" <= char <= "\u9fff" for char in term)]
    return {"zh": terms(data.get("zh")), "en": en}


def generate_annotations(text: str) -> list[dict]:
    """基于论文文本生成带分类的智能批注建议（仅在模型已配置时调用）。"""
    system = (
        "你是科研精读助手。只能从用户提供的论文原文中识别重要段落，"
        "禁止编造原文、作者、数据或引句。输出必须是严格 JSON 数组，"
        "每个元素形如 {\"category\":\"...\",\"page\":整数,\"comment\":\"...\"}。"
        "category 只能从：核心观点与创新点、研究方法与技术细节、"
        "实验数据与研究结果、研究局限与疑问、个人科研灵感 中选择。"
        "无法确定页码时用 0。"
    )
    prompt = f"论文原文如下，请给出 3-8 条批注建议：\n{text[:8000]}"
    raw = _call(prompt, system=system, max_tokens=1500)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(data, list):
        return []
    valid_categories = {
        "核心观点与创新点", "研究方法与技术细节",
        "实验数据与研究结果", "研究局限与疑问", "个人科研灵感",
    }
    result = []
    for item in data:
        if not isinstance(item, dict):
            continue
        category = str(item.get("category", "")).strip()
        comment = str(item.get("comment", "")).strip()
        try:
            page = int(item.get("page", 0))
        except (TypeError, ValueError):
            page = 0
        if category in valid_categories and comment:
            result.append({"category": category, "page": page, "comment": comment})
    return result


def translate_title(title: str) -> str:
    """把英文论文标题翻译为中文标题。仅在模型已配置时调用。"""
    system = "你是科研翻译助手。只输出中文标题，不要输出解释或额外文字。"
    return _call(f"请将以下英文论文标题翻译为简洁准确的中文标题：{title}", system=system, max_tokens=400)


def recommend_top(items: list[dict], context: str, top_n: int = 5) -> list[dict]:
    """从给定真实文献候选中选出最值得精读的若干篇。

    模型只能引用传入的候选文献，不允许生成新参考文献。
    items: [{"index": int, "title": str, "year": str, "abstract": str, ...}]
    返回: [{"index": int, "type": str, "reason": str}]
    """
    system = (
        "你是严谨的科研助手。只能从用户提供的候选文献中选择，禁止生成或虚构任何参考文献。"
        "每条推荐必须给出 type 和 reason。type 只能从："
        "基础论文、方法改进论文、工程应用论文、综述论文 中选择。"
        "只输出严格 JSON 数组，元素形如 "
        "{\"index\":整数,\"type\":\"...\",\"reason\":\"...\"}。"
    )
    candidates = [
        {
            "index": item["index"],
            "title": item.get("title", ""),
            "year": item.get("year", ""),
            "abstract": (item.get("abstract", "") or "")[:600],
        }
        for item in items
    ]
    prompt = (
        f"当前科研课题：{context}\n\n"
        f"候选文献（JSON）：\n{json.dumps(candidates, ensure_ascii=False)}\n\n"
        f"请选出最值得精读的 {top_n} 篇，按推荐优先级排序，输出 JSON 数组。"
    )
    raw = _call(prompt, system=system, max_tokens=1200)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(data, list):
        return []
    valid_types = {"基础论文", "方法改进论文", "工程应用论文", "综述论文"}
    valid_ids = {item["index"] for item in candidates if type(item.get("index")) is int}
    result, seen = [], set()
    for item in data:
        if not isinstance(item, dict):
            continue
        index = item.get("index")
        if type(index) is not int or index not in valid_ids or index in seen:
            continue
        rtype, reason = item.get("type"), item.get("reason")
        if isinstance(rtype, str) and rtype in valid_types and isinstance(reason, str) and reason.strip():
            seen.add(index)
            result.append({"index": index, "type": rtype, "reason": reason.strip()[:1000]})
    return result[:max(0, min(5, top_n))]


def answer_question(question: str, text: str) -> str:
    """针对论文连续问答。回答优先基于原文，并尽量标注页码（[Pn]）。"""
    system = (
        "你是严谨的科研助手。只能依据用户提供的论文原文回答问题，"
        "禁止编造论文、数据、公式或引句。无法从原文回答时明确说明“原文未提供足够信息”。"
        "在引用原文结论时，用 [P页码] 标注来源页码，页码用阿拉伯数字。"
    )
    prompt = f"论文原文如下：\n{text[:8000]}\n\n用户问题：{question}"
    return _call(prompt, system=system, max_tokens=1200)
