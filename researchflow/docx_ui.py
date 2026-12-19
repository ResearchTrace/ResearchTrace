"""Shared download control for reports already held by the UI."""
from __future__ import annotations


def render_comparison_docx_download(st, report, *, key: str) -> None:
    """Offer a Word download without reloading papers or recomputing analysis."""
    if not isinstance(report, dict) or not isinstance(report.get("papers"), list) or not report["papers"]:
        return
    try:
        from .docx_reports import DocxReportError, build_comparison_docx

        payload = build_comparison_docx(report)
    except ModuleNotFoundError as exc:
        if exc.name and exc.name.startswith("docx"):
            st.error("Word 导出不可用，请安装 requirements.txt 中的 python-docx 依赖。")
        else:
            st.error("Word 报告生成失败，请检查当前已保存的报告快照。")
        return
    except DocxReportError as exc:
        st.info(str(exc))
        return
    except Exception:  # noqa: BLE001
        st.error("Word 报告生成失败，请检查当前已保存的报告快照。")
        return

    st.download_button(
        "下载 Word 报告",
        payload,
        "researchflow-comparison.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        key=key,
        on_click="ignore",
        width="stretch",
    )
