FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src src
RUN npm run build && npm prune --omit=dev

# Runtime: Chromium renders the PDFs (job-card layout); Inter is the brand body font.
FROM node:22-bookworm-slim
ENV NODE_ENV=production
# Set by deploy/deploy.sh; the app writes "Portal updated from vX to vY" in the audit log when it changes.
ARG APP_VERSION=
ARG APP_COMMIT=
ENV APP_VERSION=$APP_VERSION APP_COMMIT=$APP_COMMIT
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-inter fonts-liberation ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY migrations migrations
COPY public public
RUN mkdir -p /app/data && chown node:node /app/data
ENV DATA_DIR=/app/data CHROME_PATH=/usr/bin/chromium PORT=8080
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
