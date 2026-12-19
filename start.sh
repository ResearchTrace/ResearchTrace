#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

export RESEARCHFLOW_CLOUD=1
export RESEARCHFLOW_DATA_DIR="${RESEARCHFLOW_DATA_DIR:-/mnt/workspace/researchtrace}"
export PYTHONUNBUFFERED=1

exec python -m streamlit run app.py \
    --server.address 0.0.0.0 \
    --server.port 7860 \
    --server.headless true \
    --browser.gatherUsageStats false
