# Build from the repository root, see docker-compose.build.yml
FROM python:3.12-slim-bookworm

# Debian's ffmpeg includes libx265 with 10-bit (Main10) support
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# Where to get the source code of every Debian package in this image, as the
# GPL requires for ffmpeg and x265 (see THIRD-PARTY-NOTICES.md)
RUN mkdir -p /app \
 && dpkg-query -W -f '${source:Package} ${source:Version}\n' | sort -u \
  | while read -r name version; do \
      path=$(printf %s "$version" | sed 's/:/%3A/g; s/+/%2B/g; s/~/%7E/g'); \
      echo "$name $version https://snapshot.debian.org/package/$name/$path/"; \
    done > /app/SOURCES.txt

COPY helper/requirements.txt /app/helper/requirements.txt
RUN pip install --no-cache-dir -r /app/helper/requirements.txt

COPY helper/*.py /app/helper/
COPY tv/index.html tv/main.js tv/local.js tv/nga.js tv/posters.js tv/style.css tv/icon.png /app/tv/
COPY tv/fonts/ /app/tv/fonts/
COPY LICENSE LICENSE-hourly-art THIRD-PARTY-NOTICES.md /app/

WORKDIR /app/helper
ENV DATA_DIR=/data PORT=8080 PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=1m --timeout=5s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/status', timeout=4)"
CMD ["python", "server.py"]
