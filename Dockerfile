# Alfred: the Node app. Ollama runs in its own container (see docker-compose.yml).
FROM node:22-slim

ENV NODE_ENV=production \
    ALFRED_DOCKER=1 \
    ALFRED_DATA_DIR=/data \
    WORKSPACE=/workspace \
    HOST=0.0.0.0 \
    PORT=4747 \
    NO_OPEN=1

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit && npm cache clean --force

COPY src ./src
COPY public ./public
COPY bot.js ./
COPY docker/entrypoint.sh /usr/local/bin/alfred-entrypoint

RUN mkdir -p /data /workspace && chown -R node:node /data /workspace

VOLUME ["/data", "/workspace"]
EXPOSE 4747

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4747)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["alfred-entrypoint"]
CMD ["node", "src/main.js"]
