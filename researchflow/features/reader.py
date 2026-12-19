"""论文精读工作台：左中右三栏阅读 + 批注 + 笔记 + 证据溯源。"""
from __future__ import annotations

import os
import re

import streamlit as st

from .. import db, evidence, model_interface
from ..selection_component import selection_toolbar
from ..pdf import PdfError, pdf_file_version, split_paragraphs
from ..ui import badge, category_color, status_color

CATEGORIES = [
    "核心观点与创新点",
    "研究方法与技术细节",
    "实验数据与研究结果",
    "研究局限与疑问",
    "个人科研灵感",
]


def _ensure_paragraphs(paper_id: int) -> None:
    """如果旧文献没有结构化段落，基于已提取的分页文本补建。"""
    if db.get_paragraphs(paper_id):
        return
    pages = db.get_paper_pages(paper_id)
    paragraphs: list[dict] = []
    para_index = 0
    for page in pages:
        for text in split_paragraphs(page["page_text"]):
            para_index += 1
            paragraphs.append(
                {"page_number": page["page_number"], "para_index": para_index, "text": text}
            )
    db.save_paragraphs(paper_id, paragraphs)


def _render_pdf_image(pdf_path: str, page_number: int, zoom: float) -> None:
    try:
        import pymupdf

        doc = pymupdf.open(pdf_path)
        page = doc.load_page(page_number - 1)
        matrix = pymupdf.Matrix(zoom, zoom)
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        png = pix.tobytes(output="png")
        st.image(png, width="stretch")

        doc.close()
    except Exception as exc:  # noqa: BLE001
        st.error(f"PDF 渲染失败：{exc}")


def _render_top(paper: dict, page_count: int) -> None:
    col1, col2, col3 = st.columns([1, 6, 2])
    with col1:
        if st.button("← 返回资源库", use_container_width=True, type="secondary"):
            st.session_state.pop("reading_paper_id", None)
            st.session_state.pop("reader_page", None)
            st.session_state["main_navigation"] = "我的资源库"
            st.rerun()
    with col2:
        st.markdown(f"### 《{paper['title']}》")
    with col3:
        page = st.session_state.get("reader_page", 1)
        if page_count:
            st.caption(f"阅读进度 {page} / {page_count} 页")
        else:
            st.caption("尚无可用全文页码")


def _render_left(paper: dict, project: dict, page_count: int) -> None:
    st.markdown("#### 论文信息")
    st.markdown(f"- **作者**：{paper['authors'] or '未填写'}")
    st.markdown(f"- **年份**：{paper['year'] or '未填写'}")
    st.markdown(f"- **来源**：{paper['source'] or '未填写'}")
    st.markdown(f"- **所属项目**：{project['name']}")
    st.markdown(f"- **页数**：{page_count if page_count else '未取得全文页数'}")

    st.divider()
    if page_count < 1:
        st.caption("暂无全文页码，阅读进度暂不可用。")
        return
    page = max(1, min(st.session_state.get("reader_page", 1), page_count))
    st.markdown("#### 页码导航")
    jump = st.number_input("跳转页码", min_value=1, max_value=page_count, value=min(page, page_count), step=1)
    cols = st.columns([1, 1, 1])
    with cols[0]:
        if st.button("上一页", use_container_width=True, disabled=page <= 1, type="secondary"):
            st.session_state["reader_page"] = page - 1
            st.rerun()
    with cols[1]:
        if st.button("跳转", use_container_width=True, key="jump_page_btn", type="secondary"):
            st.session_state["reader_page"] = jump
            st.rerun()
    with cols[2]:
        if st.button("下一页", use_container_width=True, disabled=page >= page_count, type="secondary"):
            st.session_state["reader_page"] = page + 1
            st.rerun()

    st.divider()
    progress = min(100, int(page / page_count * 100))
    st.progress(progress, text=f"已阅读 {progress}%")


def _handle_selection_action(paper: dict, page_number: int, action: dict | None) -> None:
    if not isinstance(action, dict):
        return
    try:
        nonce = int(action.get("nonce"))
        selected_page = int(action.get("page"))
        para_index = int(action.get("paragraph"))
    except (TypeError, ValueError):
        return
    if nonce <= st.session_state.get("reader_selection_nonce", 0):
        return
    st.session_state["reader_selection_nonce"] = nonce

    text = str(action.get("text") or "").strip()
    kind = str(action.get("action") or "")
    if kind not in {"search", "local", "explain", "annotate"} or not text or len(text) > 1800:
        st.warning("未执行操作：选区为空、过长，或操作类型无效。")
        return
    if selected_page != page_number:
        st.warning("选区页码已变化，请在当前页重新选择正文。")
        return
    paragraphs = db.get_paragraphs(paper["id"])
    source = next((p for p in paragraphs if p["page_number"] == selected_page and p["para_index"] == para_index), None)
    if not source or evidence.normalize(text) not in evidence.normalize(source["text"]):
        st.warning("选中文字无法与当前论文段落对应，未执行操作。请重新选择正文。")
        return
    selection = {"text": text, "page": selected_page, "paragraph": para_index, "nonce": nonce}
    st.session_state["reader_selection"] = selection

    if kind == "search":
        st.session_state["discovery_pending_search"] = " ".join(text.split())
        st.session_state["return_reading"] = (paper["id"], page_number)
        st.session_state.pop("reading_paper_id", None)
        st.session_state.pop("reader_page", None)
        st.rerun()
    elif kind == "local":
        st.session_state["reader_selection_matches"] = {
            "paper_id": paper["id"], **selection,
            "matches": evidence.find_matches(paper["id"], text, limit=5),
        }
    elif kind == "explain":
        st.session_state["confirm_explain"] = dict(selection, paper_id=paper["id"])
    elif kind == "annotate":
        st.session_state["reader_pending_annotation"] = {"paper_id": paper["id"], **selection}


def _render_selection_actions(paper: dict, page_number: int) -> None:
    pending_ai = st.session_state.get("confirm_explain", {})
    if pending_ai.get("paper_id") == paper["id"] and pending_ai.get("page") == page_number:
        st.info("AI 解释会将选中文本和该段上下文发送到华龙 AI，并产生模型费用。")
        if not model_interface.is_model_configured():
            st.info(model_interface.status_message())
        elif st.button("确认解释选中文段（计费）", key=f"confirm_explain_{pending_ai['nonce']}"):
            st.session_state.pop("confirm_explain", None)
            source = next((p for p in db.get_paragraphs(paper["id"]) if p["page_number"] == page_number and p["para_index"] == pending_ai["paragraph"]), None)
            if not source or evidence.normalize(pending_ai["text"]) not in evidence.normalize(source["text"]):
                st.warning("原文段落已变化，请重新选择。")
            else:
                try:
                    prompt = (f"解释论文第 {page_number} 页段落 {pending_ai['paragraph']} 中选中文本。"
                              "只依据原文，区分作者明确陈述与解释；不能补造数据或扩大结论。"
                              f"\\n选中文本：{pending_ai['text']}\\n\\n上下文：{source['text']}")
                    with st.spinner("正在解释选中文段…"):
                        answer = model_interface._call(prompt, system="你是严谨的科研阅读助手；证据不足时直说。", max_tokens=700)
                    st.session_state["reader_selection_explanation"] = {"paper_id": paper["id"], **pending_ai, "text": answer}
                    st.rerun()
                except model_interface.ModelServiceError as exc:
                    st.error(str(exc))

    if st.session_state.get("reader_pending_annotation", {}).get("paper_id") == paper["id"]:
        pending = st.session_state["reader_pending_annotation"]
        with st.form(f"selection_annotation_{pending['nonce']}"):
            st.caption(f"选区 · 第 {pending['page']} 页 · 段落 {pending['paragraph']}")
            st.text(pending["text"])
            category = st.selectbox("批注分类", CATEGORIES, key=f"selection_category_{pending['nonce']}")
            comment = st.text_area("批注内容", key=f"selection_comment_{pending['nonce']}")
            submitted = st.form_submit_button("保存选区批注", type="primary")
        if submitted:
            paper_path = paper.get("pdf_path", "")
            db.create_annotation(
                paper_id=paper["id"],
                file_version=pdf_file_version(paper_path) if paper_path and os.path.exists(paper_path) else "",
                page_number=pending["page"],
                para_index=pending["paragraph"],
                original_text=pending["text"],
                comment=comment.strip() or "对选中文本添加的个人批注。",
                category=category,
                source_type="user",
            )
            st.session_state.pop("reader_pending_annotation", None)
            st.success("选区批注已保存。")
            st.rerun()

    local_result = st.session_state.get("reader_selection_matches") or {}
    if local_result.get("paper_id") == paper["id"]:
        with st.container(border=True):
            st.markdown("**本篇论文检索** · 原文关键词命中（非 AI）")
            st.caption(f"选区：第 {local_result['page']} 页 · 段落 {local_result['paragraph']}")
            matches = local_result.get("matches", [])
            if not matches:
                st.info("未在当前论文其他段落中找到相同关键词。")
            for i, match in enumerate(matches):
                st.caption(f"第 {match['page_number']} 页 · 段落 {match['para_index']} · 匹配 {match['score']} 项")
                st.write(match["text"][:380])
                if st.button("定位到命中段落", key=f"sel_match_{paper['id']}_{i}"):
                    st.session_state["reader_page"] = match["page_number"]
                    st.session_state["reader_expand_para"] = match["para_index"]
                    st.rerun()

    explanation = st.session_state.get("reader_selection_explanation") or {}
    if explanation.get("paper_id") == paper["id"]:
        with st.container(border=True):
            st.markdown("**选中文段解释**")
            st.caption(f"第 {explanation['page']} 页 · 段落 {explanation['paragraph']}")
            st.write(explanation["text"])
            st.caption("AI 解释供参考；请对照上方原文核验。")


def _render_middle(paper: dict, page_number: int, zoom: float) -> None:
    pdf_path = paper.get("pdf_path", "")
    if not pdf_path or not os.path.exists(pdf_path):
        st.info("该论文尚未上传 PDF 全文，仅展示元数据与已有批注、笔记。可先在“我的资源库”补充上传 PDF。")
        return

    pages = {p["page_number"]: p["page_text"] for p in db.get_paper_pages(paper["id"])}
    st.markdown(f"#### 第 {page_number} 页")
    if st.session_state.get("reading_mode", "划词阅读") == "PDF 对照":
        _render_pdf_image(pdf_path, page_number, zoom)

    text = pages.get(page_number, "")
    if not text:
        st.caption("本页没有可提取的文本，可能是扫描图片。批注与检索需依赖文字内容。")
        return

    paragraphs = [p for p in db.get_paragraphs(paper["id"]) if p["page_number"] == page_number]
    if not paragraphs:
        st.caption("本页未生成结构化段落，无法进行段落批注。")
        return

    st.markdown("#### 可选择正文 · 快捷科研动作")
    st.caption("在下方文字中选中同一段内的内容；快捷键也可用按钮替代。PDF 页面本身是图片，不能直接在图上拖选。")
    action = selection_toolbar(paragraphs, page_number)
    _handle_selection_action(paper, page_number, action)
    _render_selection_actions(paper, page_number)

    st.markdown("#### 原文段落与批注")
    for para in paragraphs:
        with st.expander(
            f"第 {page_number} 页 · 段落 {para['para_index']}",
            expanded=st.session_state.get("reader_expand_para") == para["para_index"],
        ):
            st.text(para["text"])
            with st.form(f"anno_form_p{para['para_index']}"):
                category = st.selectbox("批注分类", CATEGORIES)
                comment = st.text_area("批注内容", height=80)
                saved = st.form_submit_button("保存此段批注", type="primary")
            if saved and comment.strip():
                db.create_annotation(
                    paper_id=paper["id"],
                    file_version=pdf_file_version(paper["pdf_path"]),
                    page_number=page_number,
                    para_index=para["para_index"],
                    original_text=para["text"],
                    comment=comment.strip(),
                    category=category,
                    source_type="user",
                )
                st.success("批注已保存")
                st.rerun()


def _render_right(paper: dict, project: dict, page_number: int) -> None:
    tab_overview, tab_anno, tab_note, tab_qa = st.tabs(
        ["论文概览", "智能批注", "我的笔记", "论文问答"]
    )

    with tab_overview:
        _render_overview(paper, project)

    with tab_anno:
        _render_annotations(paper, page_number)

    with tab_note:
        _render_notes(paper, project, page_number)

    with tab_qa:
        _render_qa(paper, page_number)


def _render_overview(paper: dict, project: dict) -> None:
    st.markdown("#### 论文信息")
    st.markdown(f"- **标题**：{paper['title']}")
    st.markdown(f"- **作者**：{paper['authors'] or '未填写'}")
    st.markdown(f"- **年份**：{paper['year'] or '未填写'}")
    st.markdown(f"- **来源**：{paper['source'] or '未填写'}")
    st.markdown(f"- **项目**：{project['name']}")
    st.markdown(f"- **页数**：{paper['page_count']}")
    file_path = paper.get("pdf_path") or ""
    file_version = pdf_file_version(file_path) if file_path and os.path.isfile(file_path) else "未上传 PDF"
    st.markdown(f"- **文件版本**：{file_version}")

    if model_interface.is_model_configured():
        st.markdown("### 一键精读")
        if st.button("生成结构化阅读卡片（会调用模型）", type="primary"):
            text = "\n".join(p["text"] for p in db.get_paragraphs(paper["id"]))
            with st.spinner("正在根据论文原文生成…"):
                try:
                    card = model_interface.generate_reading_card(
                        {"title": paper["title"], "authors": paper["authors"],
                         "year": paper["year"], "source": paper["source"]},
                        text,
                    )
                    st.session_state.setdefault("reader_card", {})[paper["id"]] = card
                except Exception as exc:  # noqa: BLE001
                    st.error(f"生成失败：{exc}")
        card = st.session_state.get("reader_card", {}).get(paper["id"])
        if card:
            for key, value in card.items():
                if value:
                    st.markdown(f"- **{key}**：{value}")
    else:
        st.info(model_interface.status_message())
        st.caption("当前仅展示论文元数据与本地段落信息，未生成任何 AI 结论。")

    evidence_rows = db.list_evidence(paper["id"])
    if evidence_rows:
        st.markdown("#### 已记录证据")
        for ev in evidence_rows:
            badge(ev["status"], "status")
            st.markdown(
                f"- 第 {ev['page_number']} 页 · 段落 {ev['para_index']}：{ev['original_snippet'][:120]}"
            )


def _render_annotations(paper: dict, page_number: int) -> None:
    edit_id = st.session_state.get("anno_edit_id")
    if edit_id:
        _render_annotation_edit(paper, edit_id)
        return

    st.markdown("#### 本地关键词批注建议（原文检索，非 AI）")
    st.caption("基于关键词在真实段落中扫描，可采纳为批注；不生成任何虚构内容。")
    if st.button("扫描重要段落", type="secondary"):
        suggestions = _local_suggestions(paper["id"])
        st.session_state["reader_suggestions"] = suggestions
    suggestions = st.session_state.get("reader_suggestions", [])
    for sug in suggestions:
        with st.container(border=True):
            badge(sug["category"], "category")
            st.markdown(f"第 {sug['page_number']} 页 · 段落 {sug['para_index']}")
            st.text(sug["text"][:200])
            if st.button("采纳为批注", key=f"adopt_{sug['para_index']}"):
                db.create_annotation(
                    paper_id=paper["id"],
                    file_version=pdf_file_version(paper["pdf_path"]),
                    page_number=sug["page_number"],
                    para_index=sug["para_index"],
                    original_text=sug["text"],
                    comment=sug["suggestion"],
                    category=sug["category"],
                    source_type="user",
                )
                st.success("已采纳为批注")
                st.rerun()

    st.divider()
    st.markdown("#### AI 智能批注")
    if model_interface.is_model_configured():
        if st.button("生成 AI 智能批注（会调用模型）", type="primary"):
            text = "\n".join(p["text"] for p in db.get_paragraphs(paper["id"]))
            with st.spinner("正在生成…"):
                try:
                    st.session_state["reader_ai_suggestions"] = model_interface.generate_annotations(text)
                except Exception as exc:  # noqa: BLE001
                    st.error(f"生成失败：{exc}")
        for sug in st.session_state.get("reader_ai_suggestions", []):
            with st.container(border=True):
                st.caption("AI 建议")
                badge(sug["category"], "category")
                st.markdown(f"建议页码：{sug['page']}")
                st.text(sug["comment"])
                if st.button("采纳为批注", key=f"aiadopt_{sug['comment'][:20]}"):
                    db.create_annotation(
                        paper_id=paper["id"],
                        file_version=pdf_file_version(paper["pdf_path"]),
                        page_number=int(sug.get("page") or 1),
                        para_index=0,
                        original_text="",
                        comment=sug["comment"],
                        category=sug["category"],
                        source_type="ai",
                        status="adopted",
                    )
                    st.success("AI 批注已采纳")
                    st.rerun()
    else:
        st.info(f"AI 智能批注等待模型配置。{model_interface.status_message()}")

    st.divider()
    st.markdown("#### 全部批注")
    annotations = db.list_annotations(paper["id"])
    if not annotations:
        st.caption("暂无批注。可在中间原文段落下方直接添加，或采纳上方建议。")
        return
    for ann in annotations:
        with st.container(border=True):
            _badge_row(ann["category"], ann["source_type"])
            st.markdown(f"第 {ann['page_number']} 页 · 段落 {ann['para_index']}")
            if ann["original_text"]:
                st.caption(f"原文：{ann['original_text'][:160]}")
            st.text(ann["comment"])
            cols = st.columns(3)
            with cols[0]:
                if st.button("定位", key=f"loc_{ann['id']}"):
                    st.session_state["reader_page"] = ann["page_number"]
                    st.session_state["reader_expand_para"] = ann["para_index"]
                    st.rerun()
            with cols[1]:
                if st.button("编辑", key=f"edit_{ann['id']}"):
                    st.session_state["anno_edit_id"] = ann["id"]
                    st.rerun()
            with cols[2]:
                if st.button("删除", key=f"del_{ann['id']}", type="secondary"):
                    db.delete_annotation(ann["id"])
                    st.rerun()


def _badge_row(category: str, source_type: str) -> None:
    cols = st.columns(2)
    with cols[0]:
        badge(category, "category")
    with cols[1]:
        badge("AI 批注" if source_type == "ai" else "我的批注", "neutral")


def _render_annotation_edit(paper: dict, annotation_id: int) -> None:
    ann = db.get_annotation(annotation_id)
    if not ann:
        st.error("批注不存在")
        return
    st.markdown(f"#### 编辑批注 #{ann['id']}")
    with st.form("edit_anno_form"):
        category = st.selectbox("批注分类", CATEGORIES)
        comment = st.text_area("批注内容", value=ann["comment"], height=80)
        done = st.form_submit_button("保存修改", type="primary")
    if done:
        db.update_annotation(ann["id"], comment=comment.strip(), category=category, status="modified")
        st.session_state.pop("anno_edit_id", None)
        st.success("批注已更新")
        st.rerun()


def _local_suggestions(paper_id: int) -> list[dict]:
    keyword_map = {
        "核心观点与创新点": ["创新", "首次", "提出", "贡献", "优势"],
        "研究方法与技术细节": ["方法", "网络", "模型", "算法", "框架", "技术路线"],
        "实验数据与研究结果": ["实验", "结果", "数据集", "指标", "准确率", "性能"],
        "研究局限与疑问": ["局限", "不足", "挑战", "未来", "问题"],
    }
    paragraphs = db.get_paragraphs(paper_id)
    suggestions: list[dict] = []
    seen: set[int] = set()
    for para in paragraphs:
        text = para["text"]
        for category, keywords in keyword_map.items():
            if any(kw in text for kw in keywords) and para["para_index"] not in seen:
                seen.add(para["para_index"])
                suggestion = f"【{category}】本段包含相关关键词，建议作为{category}重点精读。"
                suggestions.append(
                    {
                        "page_number": para["page_number"],
                        "para_index": para["para_index"],
                        "text": text,
                        "category": category,
                        "suggestion": suggestion,
                    }
                )
                break
        if len(suggestions) >= 10:
            break
    return suggestions


def _render_notes(paper: dict, project: dict, page_number: int) -> None:
    st.markdown("#### 新建笔记")
    with st.form("note_form"):
        title = st.text_input("标题（可选）")
        content = st.text_area("内容", height=100)
        attach = st.checkbox("附带当前检索命中证据（如有）")
        saved = st.form_submit_button("保存", type="primary")
    if saved:
        if not content.strip():
            st.error("请填写内容")
        else:
            matches = st.session_state.get("reader_matches", [])
            evidence_json = "[]"
            import json

            if attach and matches:
                evidence_json = json.dumps(
                    [
                        {
                            "page_number": m["page_number"],
                            "para_index": m["para_index"],
                            "snippet": m["text"][:200],
                        }
                        for m in matches
                    ],
                    ensure_ascii=False,
                )
            db.create_note(
                project_id=project["id"],
                paper_id=paper["id"],
                kind="note",
                title=title.strip(),
                content=content.strip(),
                evidence_json=evidence_json,
            )
            st.success("已保存")
            st.rerun()

    st.divider()
    notes = db.list_notes(project_id=project["id"], paper_id=paper["id"])
    if not notes:
        st.caption("暂无笔记。")
        return
    for note in notes:
        with st.container(border=True):
            badge("笔记", "neutral")
            if note["title"]:
                st.markdown(f"**{note['title']}**")
            st.text(note["content"])
            if note["evidence_json"] and note["evidence_json"] != "[]":
                import json

                evs = json.loads(note["evidence_json"])
                for ev in evs:
                    st.caption(f"证据：第 {ev['page_number']} 页 · 段落 {ev['para_index']}")
            if st.button("删除", key=f"delnote_{note['id']}", type="secondary"):
                db.delete_note(note["id"])
                st.rerun()


def _render_qa(paper: dict, page_number: int) -> None:
    st.markdown("#### 论文智能问答")
    st.caption("优先基于当前论文原文回答，引用标识 [P页码] 可点击跳转到对应原文页。")
    question = st.text_input("输入问题", placeholder="例如：这篇论文主要解决什么问题？")
    if st.button("提问", type="primary"):
        if not question.strip():
            st.error("请输入问题")
        elif model_interface.is_model_configured():
            with st.spinner("模型回答中…"):
                try:
                    text = "\n".join(p["text"] for p in db.get_paragraphs(paper["id"]))
                    answer = model_interface.answer_question(question.strip(), text)
                    st.session_state.setdefault("reader_answers", {})[paper["id"]] = answer
                except Exception as exc:  # noqa: BLE001
                    st.error(f"回答失败：{exc}")
        else:
            result = evidence.answer_local(paper["id"], question.strip())
            st.session_state.setdefault("reader_answers", {})[paper["id"]] = result["answer"]
            st.session_state["reader_matches"] = result["matches"]
            st.info("当前为**本地原文检索**（未配置模型），以下结果仅来自论文真实段落。")

    answer = st.session_state.get("reader_answers", {}).get(paper["id"])
    if answer:
        with st.container(border=True):
            st.markdown("**回答**")
            _render_answer_with_refs(paper, answer, question)

    matches = st.session_state.get("reader_matches", [])
    if matches:
        st.markdown("#### 对应原文证据")
        for m in matches:
            badge("原文支持", "status")
            st.markdown(f"- 第 {m['page_number']} 页 · 段落 {m['para_index']}：{m['text'][:200]}")
            cols = st.columns([1, 1])
            with cols[0]:
                if st.button("定位", key=f"loc_ev_{m['para_index']}", type="secondary"):
                    st.session_state["reader_page"] = m["page_number"]
                    st.session_state["reader_expand_para"] = m["para_index"]
                    st.rerun()
            with cols[1]:
                if st.button("保存为证据", key=f"save_ev_{m['para_index']}", type="secondary"):
                    file_version = pdf_file_version(paper["pdf_path"]) if paper.get("pdf_path") else ""
                    db.create_evidence(
                        paper_id=paper["id"],
                        file_version=file_version,
                        page_number=m["page_number"],
                        para_index=m["para_index"],
                        original_snippet=m["text"],
                        conclusion=question,
                        status="原文支持",
                        source="local",
                    )
                    st.success("证据已记录")
                    st.rerun()


def _render_answer_with_refs(paper: dict, answer: str, question: str) -> None:
    """渲染回答，将 [P页码] 引用标识替换为可点击跳转按钮。"""
    parts = re.split(r"(\[P\d+\])", answer)
    ref_index = 0
    for part in parts:
        if not part:
            continue
        m = re.fullmatch(r"\[P(\d+)\]", part)
        if m:
            page_no = int(m.group(1))
            key = f"ref_p{page_no}_{ref_index}"
            ref_index += 1
            if st.button(f"P{page_no}", key=key, type="secondary"):
                st.session_state["reader_page"] = max(1, min(page_no, paper["page_count"] or page_no))
                st.rerun()
        else:
            st.text(part)


def render(st) -> None:
    paper_id = st.session_state.get("reading_paper_id")
    if not paper_id:
        st.warning("未选择论文。请先在「我的资源库」中开始精读。")
        return
    paper = db.get_paper(paper_id)
    if not paper:
        st.error("论文不存在，可能已被删除。")
        st.session_state.pop("reading_paper_id", None)
        return
    project = db.get_project(paper["project_id"]) or {"name": "未知项目"}
    _ensure_paragraphs(paper_id)

    if "reader_page" not in st.session_state:
        st.session_state["reader_page"] = 1
    extracted_pages = db.get_paper_pages(paper_id)
    stored_page_count = max((int(item.get("page_number") or 0) for item in extracted_pages), default=0)
    page_count = max(0, int(paper.get("page_count") or 0), stored_page_count)
    if page_count == 0 and paper.get("pdf_path") and os.path.isfile(paper["pdf_path"]):
        try:
            import pymupdf
            with pymupdf.open(paper["pdf_path"]) as document:
                page_count = document.page_count
        except Exception:  # noqa: BLE001
            pass

    page = st.session_state.get("reader_page", 1)
    page = max(1, min(page, max(1, page_count)))
    st.session_state["reader_page"] = page

    st.markdown("## 论文精读")
    _render_top(paper, page_count)

    left, middle, right = st.columns([1, 2.6, 1.65], gap="small")
    with left:
        _render_left(paper, project, page_count)
    with middle:
        st.radio("阅读方式", ["划词阅读", "PDF 对照"], horizontal=True, key="reading_mode")
        zoom = st.slider("缩放", 0.8, 2.0, 1.0, 0.1, key="reader_zoom")
        _render_middle(paper, page, zoom)
    with right:
        _render_right(paper, project, page)
