# Build from the repository root, see docker-compose.build.yml
FROM python:3.12-slim-bookworm

# Debian's ffmpeg includes libx265 with 10-bit (Main10) support
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

COPY helper/requirements.txt /app/helper/requirements.txt
RUN pip install --no-cache-dir -r /app/helper/requirements.txt

COPY helper/*.py /app/helper/
COPY tv/index.html tv/main.js tv/local.js tv/nga.js tv/posters.js tv/style.css tv/icon.png /app/tv/
COPY tv/fonts/ /app/tv/fonts/
COPY LICENSE LICENSE-hourly-art /app/

WORKDIR /app/helper
ENV DATA_DIR=/data PORT=8080 PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=1m --timeout=5s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/status', timeout=4)"
CMD ["python", "server.py"]
