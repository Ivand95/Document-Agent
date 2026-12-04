FROM public.ecr.aws/docker/library/python:3.13-slim

ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/usr/src/app/app

WORKDIR /usr/src/app

RUN apt-get update && apt-get install -y \
    git \
    build-essential \
    libsndfile1 \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir uv

# CLI tools and stdio MCP servers (WP6) never run as root: the app starts them as this user
RUN useradd --system --no-create-home --shell /usr/sbin/nologin toolrunner
ENV CAPABILITY_RUN_AS_USER=toolrunner

COPY pyproject.toml uv.lock ./

RUN uv sync --no-dev

# Report charts: build matplotlib's font cache now, not on the first report (it takes ~30 s)
RUN uv run --no-sync python -c "import matplotlib.font_manager"

COPY app/ ./app/
COPY jobs/ ./jobs/

EXPOSE ${PORT:-8000}

CMD ["/bin/sh", "-c", "uv run uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --timeout-keep-alive 120 --ws-max-size 65536"]
