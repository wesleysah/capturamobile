FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/captura \
    && /opt/captura/bin/pip install --no-cache-dir 'yt-dlp[default]'
ENV PYTHON_BIN=/opt/captura/bin/python
WORKDIR /app
COPY server.mjs .
COPY public ./public
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server.mjs"]
