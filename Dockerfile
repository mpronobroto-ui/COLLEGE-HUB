FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app
COPY requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY . .

RUN useradd --system --uid 10001 --create-home jarvis \
    && mkdir -p /data \
    && chown -R jarvis:jarvis /app /data
USER jarvis

EXPOSE 8000
# Keep one worker: this version keeps live companion and viewer sockets in process memory.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
