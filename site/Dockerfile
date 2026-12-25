# The website as a small, unprivileged web server on port 8080.
# Build it from the repository's top folder: docker build -f site/Dockerfile .
FROM node:24-alpine AS builder
WORKDIR /site
COPY site/package.json site/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY site/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:alpine
COPY site/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /site/dist /usr/share/nginx/html
EXPOSE 8080
