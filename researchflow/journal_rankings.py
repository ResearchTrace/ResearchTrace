"""有来源的本地期刊分区表；不通过模型生成或估计分区。"""
from __future__ import annotations

from contextlib import closing
import csv
from datetime import date
from io import StringIO
import re

from . import db
from .identity import normalize_title, public_url

SYSTEMS = ("中科院", "JCR", "SJR")
CSV_HEADER = "期刊名称,ISSN,分区体系,年份,学科,分区,来源链接\n"


class RankingError(ValueError):
    """缺少来源、分区口径冲突或导入文件格式错误。"""


def normalize_issn(value: str) -> str:
    value = (value or "").strip().replace("-", "").upper()
    if not re.fullmatch(r"\d{7}[\dX]", value):
        return ""
    check = sum(int(value[i]) * (8 - i) for i in range(7))
    last = 10 if value[-1] == "X" else int(value[-1])
    return value[:4] + "-" + value[4:] if (check + last) % 11 == 0 else ""


def _ensure(con) -> None:
    con.execute("""CREATE TABLE IF NOT EXISTS journal_rankings (
        journal TEXT NOT NULL, journal_key TEXT NOT NULL, issn TEXT NOT NULL,
        system TEXT NOT NULL, year INTEGER NOT NULL, category TEXT NOT NULL,
        zone INTEGER NOT NULL CHECK(zone BETWEEN 1 AND 4), source_url TEXT NOT NULL,
        UNIQUE(journal_key, issn, system, year, category)
    )""")


def parse_csv(payload: bytes) -> list[dict]:
    if len(payload) > 8 * 1024 * 1024:
        raise RankingError("分区表不能超过 8 MB。")
    try:
        stream = StringIO(payload.decode("utf-8-sig"))
    except UnicodeDecodeError:
        raise RankingError("请将分区表另存为 UTF-8 CSV 再导入。") from None
    reader = csv.DictReader(stream)
    required = {"期刊名称", "分区体系", "年份", "学科", "分区", "来源链接"}
    if not reader.fieldnames or not required.issubset(reader.fieldnames):
        raise RankingError("列名不完整，请按下载的 CSV 表头整理数据。")
    records = []
    seen = {}
    for index, row in enumerate(reader, 2):
        if index > 50001:
            raise RankingError("一次最多导入 50000 条分区记录。")
        clean = {key: str(row.get(key) or "").strip() for key in required | {"ISSN"}}
        if not any(clean.values()):
            continue
        system = clean["分区体系"].upper() if clean["分区体系"].upper() in {"JCR", "SJR"} else clean["分区体系"]
        year = clean["年份"]
        zone = re.fullmatch(r"(?:Q)?([1-4])(?:区)?", clean["分区"], re.I)
        issn = normalize_issn(clean["ISSN"])
        if (not clean["期刊名称"] or len(clean["期刊名称"]) > 400 or system not in SYSTEMS
                or not year.isdigit() or not 1900 <= int(year) <= date.today().year + 1
                or not clean["学科"] or len(clean["学科"]) > 300 or not zone
                or not public_url(clean["来源链接"]) or clean["ISSN"] and not issn):
            raise RankingError(f"第 {index} 行数据无效，请核对期刊、ISSN、分区体系、年份、学科、分区和来源链接。")
        record = dict(journal=clean["期刊名称"], journal_key=normalize_title(clean["期刊名称"]),
                      issn=issn, system=system, year=int(year), category=clean["学科"],
                      zone=int(zone[1]), source_url=clean["来源链接"])
        key = tuple(record[name] for name in ("journal_key", "issn", "system", "year", "category"))
        if key in seen and seen[key] != record["zone"]:
            raise RankingError(f"第 {index} 行与同表中已有记录的分区冲突，未导入。")
        seen[key] = record["zone"]
        records.append(record)
    if not records:
        raise RankingError("表内没有分区数据。表头模板不包含示例分区。")
    return records


def import_csv(payload: bytes) -> int:
    records = parse_csv(payload)
    inserted = 0
    with closing(db.get_conn()) as con, con:
        _ensure(con)
        for record in records:
            keys = ("journal_key", "issn", "system", "year", "category")
            existing = con.execute(
                "SELECT zone FROM journal_rankings WHERE journal_key=? AND issn=? AND system=? AND year=? AND category=?",
                tuple(record[key] for key in keys),
            ).fetchone()
            if existing and existing[0] != record["zone"]:
                raise RankingError("本机已有相同期刊、年份和学科但分区不同的记录，未覆盖。请先核对来源。")
            columns = ("journal", "journal_key", "issn", "system", "year", "category", "zone", "source_url")
            cur = con.execute("INSERT OR IGNORE INTO journal_rankings VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                              tuple(record[key] for key in columns))
            inserted += cur.rowcount
    return inserted


def records() -> list[dict]:
    with closing(db.get_conn()) as con:
        exists = con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='journal_rankings'").fetchone()
        if not exists:
            return []
        return [dict(row) for row in con.execute("SELECT * FROM journal_rankings ORDER BY system, year DESC, journal, category")]


def match(item: dict, rows: list[dict]) -> list[dict]:
    identifiers = {normalize_issn(value) for value in str(item.get("issn") or "").split(";")} - {""}
    name = normalize_title(item.get("venue") or "")
    result = []
    for row in rows:
        if identifiers and row["issn"]:
            valid = row["issn"] in identifiers
        else:
            valid = bool(name) and name == row["journal_key"]
        if valid:
            result.append(row)
    return result


def label(record: dict) -> str:
    zone = str(record["zone"]) + "区" if record["system"] == "中科院" else "Q" + str(record["zone"])
    return f"{record['system']} {record['year']} · {record['category']} · {zone}"
