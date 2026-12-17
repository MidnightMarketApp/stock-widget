# The Midnight Market Discord bot on its own (Railway). The widget itself is built by GitHub Actions, not this.
FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-color-emoji fonts-dejavu-core ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium STATE_DIR=/data NODE_ENV=production
WORKDIR /app
COPY server/package.json server/
RUN cd server && npm install --omit=dev --no-audit --no-fund
COPY src ./src
COPY assets ./assets
COPY server ./server
# Add private owner controls only to the container copy of the gateway.
RUN node server/build-hosted-bot.cjs && node --check src/hosted-bot.js && mv src/hosted-bot.js src/bot.js
CMD ["node", "server/index.js"]
