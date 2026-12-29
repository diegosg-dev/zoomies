# The website as a small, unprivileged Node server on port 8080 (static dist + waitlist endpoint).
# Build it from the repository's top folder: docker build -f site/Dockerfile .
FROM node:24-alpine AS builder
WORKDIR /site
COPY site/package.json site/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY site/ ./
RUN npm run build

FROM node:24-alpine
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY --from=builder --chown=node:node /site/dist ./dist
COPY --chown=node:node site/server.mjs site/waitlist.mjs site/download.mjs site/releases.mjs site/package.json ./
ENV NODE_ENV=production PORT=8080 WAITLIST_FILE=/data/waitlist.ndjson DOWNLOAD_DIR=/data/download
# Launching soon: nothing is handed out. Take this line away on launch day, and every button downloads the newest release.
ENV RELEASES=off
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
