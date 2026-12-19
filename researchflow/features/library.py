"""我的资源库：科研项目、PDF 上传、文献保存与列表、分页预览。"""
from __future__ import annotations

import uuid
from pathlib import Path

import streamlit as st

from .. import db
from ..config import UPLOAD_DIR
from ..literature import detect_pdf_metadata
from ..pdf import PdfError, extract_pdf_document, sanitize_filename


def _ensure_upload_dir(project_name: str) -> Path:
    safe = sanitize_filename(project_name) or "project"
    dir = UPLOAD_DIR / safe
    dir.mkdir(parents=True, exist_ok=True)
    return dir


def _save_upload(project_name: str, file) -> Path:
    """把上传的 PDF 保存到 data/uploads/项目名/ 下，避免重名覆盖。"""
    upload_dir = _ensure_upload_dir(project_name)
    name = sanitize_filename(file.name)
    stem = Path(name).stem
    target = upload_dir / name
    counter = 1
    while target.exists():
        target = upload_dir / f"{stem}_{counter}_{uuid.uuid4().hex[:8]}.pdf"
        counter += 1
    with open(target, "wb") as fh:
        fh.write(file.getbuffer())
    return target


def _default_project_id() -> int:
    """没有选中项目时，自动创建“默认项目”并返回其 ID。"""
    projects = db.list_projects()
    for p in projects:
        if p["name"] == "默认项目":
            return p["id"]
    return db.create_project("默认项目", "全学科")


def render(st) -> None:
    st.markdown("## 我的资源库")
    st.caption("创建科研项目、导入 PDF、管理文献，所有数据保存在本地，刷新后不丢失。")

    projects = db.list_projects()

    with st.container(border=True):
        st.markdown("### 新建科研项目")
        with st.form("create_project_form"):
            name = st.text_input("项目名称", placeholder="例如：目标检测文献调研")
            field = st.text_input("研究方向", placeholder="例如：计算机视觉 / 自动化", max_chars=40)
            desc = st.text_area("项目说明（可选）", height=60)
            created = st.form_submit_button("创建项目", type="primary")
        if created:
            if not name.strip():
                st.error("请填写项目名称")
            else:
                pid = db.create_project(name.strip(), field.strip(), desc.strip())
                st.session_state.active_project = pid
                st.success(f"项目已创建：{name.strip()}")
                st.rerun()

    if not projects:
        st.info("还没有任何科研项目。你可以先创建一个，或直接在下方导入 PDF（会自动创建“默认项目”）。")
        _render_default_upload_block(st)
        return

    # 选择项目
    def _label(p: dict) -> str:
        return f"{p['name']}　·　{p['field']}" if p["field"] else p["name"]

    active_label = st.selectbox("当前项目", [_label(p) for p in projects])
    active_project = next((p for p in projects if _label(p) == active_label), projects[0])
    st.session_state.active_project = active_project["id"]

    col1, col2 = st.columns([4, 1])
    with col2:
        if st.button("删除当前项目", use_container_width=True, type="secondary"):
            db.delete_project(active_project["id"])
            st.session_state.pop("active_project", None)
            st.rerun()

    st.divider()
    _render_papers_panel(st, active_project)


def _render_default_upload_block(st) -> None:
    st.markdown("### 直接导入 PDF")
    with st.form("default_upload_form"):
        file = st.file_uploader("选择 PDF 文件", type=["pdf"])
        title = st.text_input("文献标题（默认取文件名）")
        if st.form_submit_button("导入并提取", type="primary"):
            if not file:
                st.error("请选择一个 PDF 文件")
            else:
                _handle_upload(st, "默认项目", _default_project_id(), file, title)


def _render_papers_panel(st, project: dict) -> None:
    st.markdown(f"### 文献管理 · {project['name']}")
    papers = db.list_papers(project["id"])

    with st.expander("上传 PDF 并自动提取分页文本", expanded=True):
        with st.form("upload_form"):
            file = st.file_uploader("选择 PDF 文件", type=["pdf"])
            title = st.text_input("文献标题（默认取文件名）", value="")
            authors = st.text_input("作者（可选）")
            year = st.text_input("年份（可选）", max_chars=4)
            source = st.text_input("来源 / 期刊（可选）")
            tags = st.text_input("标签（可选，逗号分隔）")
            uploaded = st.form_submit_button("上传并提取", type="primary")
        if uploaded:
            if not file:
                st.error("请选择一个 PDF 文件")
            else:
                _handle_upload(st, project["name"], project["id"], file, title,
                               authors, year, source, tags)

    with st.expander("手动添加文献（无 PDF 也可）", expanded=False):
        with st.form("manual_paper_form"):
            title = st.text_input("标题")
            authors = st.text_input("作者（可选）")
            year = st.text_input("年份（可选）", max_chars=4)
            source = st.text_input("来源 / 期刊（可选）")
            doi = st.text_input("DOI（可选）")
            abstract = st.text_area("摘要（可选）", height=80)
            tags = st.text_input("标签（可选，逗号分隔）")
            saved = st.form_submit_button("保存文献")
        if saved:
            if not title.strip():
                st.error("请填写文献标题")
            else:
                db.create_paper(
                    project["id"], title.strip(), authors.strip(), year.strip(),
                    source.strip(), doi.strip(), abstract.strip(), "", 0,
                    "待阅读", tags.strip(),
                )
                st.success("文献已保存")
                st.rerun()

    st.markdown("#### 文献列表")
    if not papers:
        st.caption("该项目还没有文献，上传 PDF 或手动添加一篇。")
        return

    st.dataframe(
        [
            {
                "ID": p["id"], "标题": p["title"], "作者": p["authors"],
                "年份": p["year"], "来源": p["source"], "页数": p["page_count"],
                "状态": p["status"], "标签": p["tags"],
            }
            for p in papers
        ],
        use_container_width=True,
        hide_index=True,
    )

    options = {f"{p['id']} · {p['title']}": p["id"] for p in papers}
    pick = st.selectbox("查看文献分页文本", ["— 请选择 —"] + list(options.keys()))
    if pick != "— 请选择 —":
        _show_paper_pages(st, options[pick])

    st.divider()
    read_pick = st.selectbox("选择文献进行精读", ["— 请选择 —"] + list(options.keys()))
    if st.button("开始精读", type="primary"):
        if read_pick == "— 请选择 —":
            st.error("请先选择一篇文献")
        else:
            st.session_state["reading_paper_id"] = options[read_pick]
            st.session_state["reader_page"] = 1
            st.rerun()


def _handle_upload(st, project_name, project_id, file, title, authors="", year="", source="", tags="") -> None:
    try:
        path = _save_upload(project_name, file)
        result = extract_pdf_document(path)
        # 自动识别 PDF 元数据，允许用户后续手动修正
        detected = detect_pdf_metadata(path)
        paper_title = (title or file.name).strip() or detected.get("title", "") or file.name
        paper_authors = authors or detected.get("authors", "")
        paper_year = year or detected.get("year", "")
        paper_id = db.create_paper(
            project_id=project_id, title=paper_title, authors=paper_authors, year=paper_year,
            source=source or "", pdf_path=str(path), page_count=result["page_count"],
            status="待阅读", tags=tags or "",
        )
        db.save_paper_pages(paper_id, [
            {"page_number": p["page_number"], "page_text": p["page_text"]}
            for p in result["pages"]
        ])
        db.save_paragraphs(paper_id, [
            {"page_number": p["page_number"], "para_index": para["para_index"], "text": para["text"]}
            for p in result["pages"]
            for para in p["paragraphs"]
        ])
        st.success(f"已导入《{paper_title}》，共 {result['page_count']} 页，提取 {result['total_chars']} 个字符。")
        with st.expander("查看提取结果（前两页预览）", expanded=False):
            for page in result["pages"][:2]:
                st.markdown(f"**第 {page['page_number']} 页**")
                st.text(page["page_text"][:800])
    except PdfError as exc:
        st.error(f"PDF 提取失败：{exc}")
    except Exception as exc:  # noqa: BLE001
        st.error(f"导入失败：{exc}")


def _show_paper_pages(st, paper_id: int) -> None:
    paper = db.get_paper(paper_id)
    if not paper:
        st.error("文献不存在")
        return
    pages = db.get_paper_pages(paper_id)
    st.markdown(f"**《{paper['title']}》**　·　{paper['year']}　·　共 {paper['page_count']} 页")
    if not pages:
        st.caption("该文献尚未提取分页文本。")
        return
    for page in pages:
        with st.expander(f"第 {page['page_number']} 页"):
            st.text(page["page_text"] if page["page_text"] else "（本页无可提取文本，可能是扫描图片）")
