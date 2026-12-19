FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    RESEARCHFLOW_CLOUD=1 \
    RESEARCHFLOW_DATA_DIR=/mnt/workspace/researchtrace

WORKDIR /home/user/app
COPY requirements.txt ./
RUN python -m pip install -r requirements.txt

COPY app.py start.sh ./
COPY researchflow/ ./researchflow/
COPY assets/researchtrace-logo.png ./assets/researchtrace-logo.png
COPY .streamlit/config.toml ./.streamlit/config.toml

EXPOSE 7860
CMD ["bash", "start.sh"]
