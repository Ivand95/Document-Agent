# tool-runner: runs admin-written code tools (WP4b). No app code, no secrets but its own token.
FROM public.ecr.aws/docker/library/python:3.13-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /runner

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && rm -rf /root/.cache

COPY runner.py harness.py ./
RUN useradd --system --no-create-home --shell /usr/sbin/nologin runner

USER runner
EXPOSE 8080
CMD ["python", "-I", "runner.py"]
