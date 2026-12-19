"""Browser-side selectable text toolbar for the Streamlit reader."""
from __future__ import annotations

from pathlib import Path

import streamlit as st
import streamlit.components.v1 as components

_COMPONENT = components.declare_component(
    "researchflow_selection_toolbar",
    path=str(Path(__file__).resolve().parent / "components" / "selection_toolbar"),
)


def selection_toolbar(paragraphs: list[dict], page_number: int, height: int = 275):
    """Render selectable extracted paragraph text and return the most recent action."""
    normalized = [
        {
            "text": str(item.get("text") or ""),
            "page": int(item.get("page_number") or page_number),
            "paragraph": int(item.get("para_index") or 0),
        }
        for item in paragraphs if str(item.get("text") or "").strip()
    ]
    return _COMPONENT(
        paragraphs=normalized,
        page=int(page_number),
        height=height,
        key=f"rf_selection_{page_number}",
        default=None,
    )
