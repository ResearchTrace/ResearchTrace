"""SQLite 数据持久化层。

设计目标：文献、知识库、智能体、绘图、PPT 等功能共用同一份数据，
但各自只读写自己关心的表，避免相互耦合。
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .config import DB_PATH, ensure_dirs
from .identity import identity_conflict, normalize_arxiv, normalize_doi, same_paper


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def get_conn() -> sqlite3.Connection:
    ensure_dirs()
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    field         TEXT DEFAULT '',
    description   TEXT DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title         TEXT NOT NULL,
    authors       TEXT DEFAULT '',
    year          TEXT DEFAULT '',
    source        TEXT DEFAULT '',
    doi           TEXT DEFAULT '',
    abstract      TEXT DEFAULT '',
    pdf_path      TEXT DEFAULT '',
    page_count    INTEGER DEFAULT 0,
    status        TEXT DEFAULT '待阅读',
    tags          TEXT DEFAULT '',
    arxiv_id      TEXT DEFAULT '',
    cited_by      INTEGER DEFAULT 0,
    open_access_url TEXT DEFAULT '',
    paper_type    TEXT DEFAULT '',
    pdf_hash      TEXT DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 保存 PDF 分页提取的文本，保留页码，为证据溯源与 AI 精读打底
CREATE TABLE IF NOT EXISTS paper_pages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    page_text   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    content     TEXT NOT NULL,
    status      TEXT DEFAULT '已记录',
    created_at  TEXT NOT NULL
);

-- PDF 分页后的结构化段落，段落编号全文唯一，用于证据定位与段落批注
CREATE TABLE IF NOT EXISTS paragraphs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    para_index  INTEGER NOT NULL,
    text        TEXT NOT NULL
);

-- 批注：用户批注与 AI 批注统一存储，用 source_type 区分
CREATE TABLE IF NOT EXISTS annotations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id      INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    file_version  TEXT DEFAULT '',
    page_number   INTEGER NOT NULL,
    para_index    INTEGER DEFAULT 0,
    original_text TEXT DEFAULT '',
    comment       TEXT NOT NULL,
    category      TEXT NOT NULL,
    source_type   TEXT DEFAULT 'user',   -- user / ai
    status        TEXT DEFAULT 'active', -- active / adopted / modified / deleted
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 科研笔记与组会素材
CREATE TABLE IF NOT EXISTS notes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    paper_id      INTEGER REFERENCES papers(id) ON DELETE SET NULL,
    kind          TEXT DEFAULT 'note',   -- note / meeting_material
    title         TEXT DEFAULT '',
    content       TEXT NOT NULL,
    evidence_json TEXT DEFAULT '[]',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 科研证据：结论关联文献ID、文件版本、页码、段落编号、原文片段与状态
CREATE TABLE IF NOT EXISTS evidence (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id         INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    file_version     TEXT DEFAULT '',
    page_number      INTEGER NOT NULL,
    para_index       INTEGER DEFAULT 0,
    original_snippet TEXT DEFAULT '',
    conclusion       TEXT DEFAULT '',
    status           TEXT NOT NULL,       -- 原文支持 / AI综合分析 / 待验证假设 / 证据不足
    source           TEXT DEFAULT 'local',-- user / local / model
    created_at       TEXT NOT NULL
);

-- 文献发现页收藏的论文（个人收藏夹，尚未导入具体项目）
CREATE TABLE IF NOT EXISTS saved_items (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    title          TEXT NOT NULL,
    title_zh       TEXT DEFAULT '',
    authors        TEXT DEFAULT '',
    year           TEXT DEFAULT '',
    venue          TEXT DEFAULT '',
    abstract       TEXT DEFAULT '',
    doi            TEXT DEFAULT '',
    arxiv_id       TEXT DEFAULT '',
    url            TEXT DEFAULT '',
    open_access_url TEXT DEFAULT '',
    is_open_access INTEGER DEFAULT 0,
    cited_by       INTEGER DEFAULT 0,
    paper_type     TEXT DEFAULT '',
    relevance      TEXT DEFAULT '',
    reason         TEXT DEFAULT '',
    source         TEXT DEFAULT '',
    created_at     TEXT NOT NULL
);

-- 待对比文献列表（为多文献分析做准备）
CREATE TABLE IF NOT EXISTS compare_list (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    saved_item_id  INTEGER NOT NULL REFERENCES saved_items(id) ON DELETE CASCADE,
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS latest_comparison_report (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    paper_ids_json TEXT NOT NULL,
    report_json    TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_papers_project ON papers(project_id);
CREATE INDEX IF NOT EXISTS idx_pages_paper ON paper_pages(paper_id);
CREATE INDEX IF NOT EXISTS idx_paragraphs_paper ON paragraphs(paper_id);
CREATE INDEX IF NOT EXISTS idx_annotations_paper ON annotations(paper_id);
CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project_id);
CREATE INDEX IF NOT EXISTS idx_notes_paper ON notes(paper_id);
CREATE INDEX IF NOT EXISTS idx_evidence_paper ON evidence(paper_id);
"""


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(SCHEMA)
    _migrate_schema()


def _migrate_schema() -> None:
    """兼容旧数据库：为已存在的 papers 表补齐第三阶段新增字段。"""
    with get_conn() as conn:
        existing = {row[1] for row in conn.execute("PRAGMA table_info(papers)")}
        for column, ddl in [
            ("arxiv_id", "TEXT DEFAULT ''"),
            ("cited_by", "INTEGER DEFAULT 0"),
            ("open_access_url", "TEXT DEFAULT ''"),
            ("paper_type", "TEXT DEFAULT ''"),
            ("pdf_hash", "TEXT DEFAULT ''"),
        ]:
            if column not in existing:
                conn.execute(f"ALTER TABLE papers ADD COLUMN {column} {ddl}")
        for table in ('papers', 'saved_items'):
            fields = {row[1] for row in conn.execute(f'PRAGMA table_info({table})')}
            for column, ddl in [('provenance_json', "TEXT DEFAULT '{}'"), ('issn', "TEXT DEFAULT ''")]:
                if column not in fields:
                    conn.execute(f'ALTER TABLE {table} ADD COLUMN {column} {ddl}')


# ---- 科研项目 ----
def create_project(name: str, field: str = "", description: str = "") -> int:
    now = _now()
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO projects (name, field, description, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (name, field, description, now, now),
        )
        return int(cur.lastrowid)


def list_projects() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT p.*, "
            "(SELECT COUNT(*) FROM papers k WHERE k.project_id = p.id) AS paper_count "
            "FROM projects p ORDER BY p.updated_at DESC, p.id DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def get_project(project_id: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return dict(row) if row else None


def delete_project(project_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))


# ---- 文献 ----
def create_paper(
    project_id: int,
    title: str,
    authors: str = "",
    year: str = "",
    source: str = "",
    doi: str = "",
    abstract: str = "",
    pdf_path: str = "",
    page_count: int = 0,
    status: str = "待阅读",
    tags: str = "",
    arxiv_id: str = "",
    cited_by: int | None = None,
    open_access_url: str = "",
    paper_type: str = "",
    pdf_hash: str = "",
    provenance_json: str = "{}",
    issn: str = "",
    document: dict | None = None,
) -> int:
    now = _now()
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO papers (project_id, title, authors, year, source, doi, abstract, "
            "pdf_path, page_count, status, tags, arxiv_id, cited_by, open_access_url, "
            "paper_type, pdf_hash, provenance_json, issn, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (project_id, title, authors, year, source, doi, abstract,
             pdf_path, page_count, status, tags, arxiv_id, cited_by, open_access_url,
             paper_type, pdf_hash, provenance_json, issn, now, now),
        )
        paper_id = int(cur.lastrowid)
        if document is not None:
            _replace_document(conn, paper_id, document)
        return paper_id


def _replace_document(conn: sqlite3.Connection, paper_id: int, document: dict) -> None:
    """Replace extracted text in the caller's transaction, without touching annotations."""
    conn.execute("DELETE FROM paper_pages WHERE paper_id = ?", (paper_id,))
    conn.execute("DELETE FROM paragraphs WHERE paper_id = ?", (paper_id,))
    conn.executemany(
        "INSERT INTO paper_pages (paper_id, page_number, page_text) VALUES (?, ?, ?)",
        [(paper_id, page["page_number"], page["page_text"]) for page in document["pages"]],
    )
    conn.executemany(
        "INSERT INTO paragraphs (paper_id, page_number, para_index, text) VALUES (?, ?, ?, ?)",
        [(paper_id, page["page_number"], para["para_index"], para["text"])
         for page in document["pages"] for para in page["paragraphs"]],
    )


def attach_paper_pdf(paper_id: int, pdf_path: str, pdf_hash: str, document: dict,
                     provenance_json: str | None = None) -> None:
    with get_conn() as conn:
        conn.execute(
            "UPDATE papers SET pdf_path = ?, pdf_hash = ?, page_count = ?, updated_at = ? WHERE id = ?",
            (pdf_path, pdf_hash, document["page_count"], _now(), paper_id),
        )
        if provenance_json:
            conn.execute("UPDATE papers SET provenance_json = ? WHERE id = ?", (provenance_json, paper_id))
        _replace_document(conn, paper_id, document)


def list_papers(project_id: int | None = None) -> list[dict]:
    sql = "SELECT * FROM papers"
    params: tuple = ()
    if project_id is not None:
        sql += " WHERE project_id = ?"
        params = (project_id,)
    sql += " ORDER BY updated_at DESC, id DESC"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def get_paper(paper_id: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        return dict(row) if row else None


def update_paper(paper_id: int, **fields) -> None:
    if not fields:
        return
    fields["updated_at"] = _now()
    allowed = {"title", "authors", "year", "source", "doi", "abstract",
               "pdf_path", "page_count", "status", "tags", "arxiv_id",
               "cited_by", "open_access_url", "paper_type", "pdf_hash", "provenance_json", "issn"}
    if not set(fields).issubset(allowed | {"updated_at"}):
        raise ValueError("Unsupported paper field")
    sets = ", ".join(f"{k} = ?" for k in fields)
    values = [fields[k] for k in fields]
    values.append(paper_id)
    with get_conn() as conn:
        conn.execute(f"UPDATE papers SET {sets} WHERE id = ?", values)


def delete_paper(paper_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))


# ---- PDF 分页文本 ----
def save_paper_pages(paper_id: int, pages: list[dict]) -> None:
    """pages: [{"page_number": 1, "page_text": "..."}]"""
    with get_conn() as conn:
        conn.execute("DELETE FROM paper_pages WHERE paper_id = ?", (paper_id,))
        conn.executemany(
            "INSERT INTO paper_pages (paper_id, page_number, page_text) VALUES (?, ?, ?)",
            [(paper_id, p["page_number"], p["page_text"]) for p in pages],
        )


def get_paper_pages(paper_id: int) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT page_number, page_text FROM paper_pages WHERE paper_id = ? "
            "ORDER BY page_number ASC",
            (paper_id,),
        ).fetchall()
        return [dict(r) for r in rows]


# ---- 首页任务记录 ----
def save_task(content: str, status: str = "已记录") -> int:
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO tasks (content, status, created_at) VALUES (?, ?, ?)",
            (content, status, _now()),
        )
        return int(cur.lastrowid)


def list_tasks(limit: int = 20) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(r) for r in rows]


# ---- 结构化段落 ----
def save_paragraphs(paper_id: int, paragraphs: list[dict]) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM paragraphs WHERE paper_id = ?", (paper_id,))
        conn.executemany(
            "INSERT INTO paragraphs (paper_id, page_number, para_index, text) "
            "VALUES (?, ?, ?, ?)",
            [
                (paper_id, p["page_number"], p["para_index"], p["text"])
                for p in paragraphs
            ],
        )


def get_paragraphs(paper_id: int) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT page_number, para_index, text FROM paragraphs WHERE paper_id = ? "
            "ORDER BY para_index ASC",
            (paper_id,),
        ).fetchall()
        return [dict(r) for r in rows]


# ---- 批注 ----
def create_annotation(
    paper_id: int,
    file_version: str,
    page_number: int,
    original_text: str,
    comment: str,
    category: str,
    para_index: int = 0,
    source_type: str = "user",
    status: str = "active",
) -> int:
    now = _now()
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO annotations (paper_id, file_version, page_number, para_index, "
            "original_text, comment, category, source_type, status, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (paper_id, file_version, page_number, para_index, original_text,
             comment, category, source_type, status, now, now),
        )
        return int(cur.lastrowid)


def list_annotations(paper_id: int, source_type: str | None = None) -> list[dict]:
    sql = "SELECT * FROM annotations WHERE paper_id = ?"
    params: list = [paper_id]
    if source_type:
        sql += " AND source_type = ?"
        params.append(source_type)
    sql += " ORDER BY page_number ASC, para_index ASC, id ASC"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def get_annotation(annotation_id: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM annotations WHERE id = ?", (annotation_id,)
        ).fetchone()
        return dict(row) if row else None


def update_annotation(annotation_id: int, **fields) -> None:
    if not fields:
        return
    fields["updated_at"] = _now()
    allowed = {"comment", "category", "status", "page_number", "para_index",
               "original_text", "file_version"}
    if not set(fields).issubset(allowed | {"updated_at"}):
        raise ValueError("Unsupported paper field")
    sets = ", ".join(f"{k} = ?" for k in fields)
    values = [fields[k] for k in fields]
    values.append(annotation_id)
    with get_conn() as conn:
        conn.execute(f"UPDATE annotations SET {sets} WHERE id = ?", values)


def delete_annotation(annotation_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM annotations WHERE id = ?", (annotation_id,))


# ---- 科研笔记 / 组会素材 ----
def create_note(
    project_id: int,
    content: str,
    kind: str = "note",
    paper_id: int | None = None,
    title: str = "",
    evidence_json: str = "[]",
) -> int:
    now = _now()
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO notes (project_id, paper_id, kind, title, content, "
            "evidence_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (project_id, paper_id, kind, title, content, evidence_json, now, now),
        )
        return int(cur.lastrowid)


def list_notes(
    project_id: int | None = None,
    paper_id: int | None = None,
    kind: str | None = None,
) -> list[dict]:
    sql = "SELECT * FROM notes"
    clauses: list[str] = []
    params: list = []
    if project_id is not None:
        clauses.append("project_id = ?")
        params.append(project_id)
    if paper_id is not None:
        clauses.append("paper_id = ?")
        params.append(paper_id)
    if kind:
        clauses.append("kind = ?")
        params.append(kind)
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY updated_at DESC, id DESC"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def update_note(note_id: int, **fields) -> None:
    if not fields:
        return
    fields["updated_at"] = _now()
    allowed = {"title", "content", "kind", "evidence_json"}
    if not set(fields).issubset(allowed | {"updated_at"}):
        raise ValueError("Unsupported paper field")
    sets = ", ".join(f"{k} = ?" for k in fields)
    values = [fields[k] for k in fields]
    values.append(note_id)
    with get_conn() as conn:
        conn.execute(f"UPDATE notes SET {sets} WHERE id = ?", values)


def delete_note(note_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))


# ---- 科研证据 ----
def create_evidence(
    paper_id: int,
    file_version: str,
    page_number: int,
    original_snippet: str,
    conclusion: str,
    status: str,
    source: str = "local",
    para_index: int = 0,
) -> int:
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO evidence (paper_id, file_version, page_number, para_index, "
            "original_snippet, conclusion, status, source, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (paper_id, file_version, page_number, para_index, original_snippet,
             conclusion, status, source, _now()),
        )
        return int(cur.lastrowid)


def list_evidence(paper_id: int) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM evidence WHERE paper_id = ? ORDER BY created_at DESC, id DESC",
            (paper_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def delete_evidence(evidence_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM evidence WHERE id = ?", (evidence_id,))


# ---- 文献发现：收藏夹 ----
def save_saved_item(item: dict) -> int:
    # Local imports avoid coupling database initialization to the model/UI modules.
    from .literature import _requires_source, validate_candidate

    item = validate_candidate(item, require_source=_requires_source(item))
    now = _now()
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO saved_items (title, title_zh, authors, year, venue, abstract, "
            "doi, arxiv_id, url, open_access_url, is_open_access, cited_by, paper_type, "
            "relevance, reason, source, provenance_json, issn, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                item.get("title", ""), item.get("title_zh", ""), item.get("authors", ""),
                item.get("year", ""), item.get("venue", ""), item.get("abstract", ""),
                item.get("doi", ""), item.get("arxiv_id", ""), item.get("url", ""),
                item.get("open_access_url", ""), int(item.get("is_open_access", 0)),
                item.get("cited_by"), item.get("paper_type", ""),
                item.get("relevance", ""), item.get("reason", ""),
                item.get("source", ""), item.get("provenance_json", "{}"), item.get("issn", ""), now,
            ),
        )
        return int(cur.lastrowid)


def list_saved_items() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM saved_items ORDER BY created_at DESC, id DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def get_saved_item(saved_id: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM saved_items WHERE id = ?", (saved_id,)).fetchone()
        return dict(row) if row else None


def delete_saved_item(saved_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM saved_items WHERE id = ?", (saved_id,))


def _find_identity(table: str, doi: str, arxiv_id: str, title: str, project_id: int | None = None) -> dict | None:
    if table not in {'papers', 'saved_items'}:
        raise ValueError('Unsupported identity table')
    sql = f'SELECT * FROM {table}'
    params = ()
    if project_id is not None:
        sql += ' WHERE project_id = ?'
        params = (project_id,)
    with get_conn() as conn:
        rows = conn.execute(sql + ' ORDER BY id', params).fetchall()
    for row in rows:
        if identity_conflict(dict(row), doi, arxiv_id, title):
            raise ValueError("相同文献标识符关联了冲突的题名或另一标识符，请人工核对。")
    matches = [dict(row) for row in rows if same_paper(dict(row), doi, arxiv_id, title)]
    # Prefer exact identifier matches over the complete-title fallback.
    normalized_doi, normalized_arxiv = normalize_doi(doi), normalize_arxiv(arxiv_id)
    for item in matches:
        if normalized_doi and normalize_doi(item.get('doi') or '') == normalized_doi:
            return item
        if normalized_arxiv and normalize_arxiv(item.get('arxiv_id') or '') == normalized_arxiv:
            return item
    return matches[0] if matches else None


def find_paper_by_identifiers(doi: str, arxiv_id: str, title: str, project_id: int | None = None) -> dict | None:
    return _find_identity('papers', doi, arxiv_id, title, project_id)


def find_saved_item_by_identifiers(doi: str, arxiv_id: str, title: str) -> dict | None:
    return _find_identity('saved_items', doi, arxiv_id, title)


# ---- 文献发现：待对比列表 ----
def add_to_compare(saved_item_id: int) -> None:
    with get_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO compare_list (saved_item_id, created_at) VALUES (?, ?)",
            (saved_item_id, _now()),
        )


def list_compare() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT s.* FROM compare_list c JOIN saved_items s ON s.id = c.saved_item_id "
            "ORDER BY c.created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def remove_from_compare(saved_item_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM compare_list WHERE saved_item_id = ?", (saved_item_id,))


def is_in_compare(saved_item_id: int) -> bool:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT 1 FROM compare_list WHERE saved_item_id = ?", (saved_item_id,)
        ).fetchone()
        return row is not None


def save_comparison_report(paper_ids: list[int], report: dict) -> None:
    """Persist the latest evidence-checked comparison for reports and figures."""
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO latest_comparison_report (id, paper_ids_json, report_json, updated_at) "
            "VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET "
            "paper_ids_json = excluded.paper_ids_json, report_json = excluded.report_json, "
            "updated_at = excluded.updated_at",
            (json.dumps([int(i) for i in paper_ids]), json.dumps(report, ensure_ascii=False), _now()),
        )


def get_comparison_report() -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT paper_ids_json, report_json, updated_at FROM latest_comparison_report WHERE id = 1"
        ).fetchone()
    if not row:
        return None
    try:
        report = json.loads(row["report_json"])
        # JSON object keys are strings; the comparison and export views use integer paper IDs.
        report["matrix"] = {int(k): v for k, v in report["matrix"].items()}
        return {
            "paper_ids": json.loads(row["paper_ids_json"]),
            "report": report,
            "updated_at": row["updated_at"],
        }
    except (ValueError, TypeError, KeyError, AttributeError):
        return None
