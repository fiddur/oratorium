FROM node:24-alpine AS builder

RUN corepack enable
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/embed/package.json apps/embed/
COPY apps/admin/package.json apps/admin/
COPY apps/backend/package.json apps/backend/

RUN pnpm install --frozen-lockfile --ignore-scripts

COPY packages/shared/ packages/shared/
COPY apps/embed/ apps/embed/
COPY apps/admin/ apps/admin/

RUN pnpm --filter oratorium-embed build && pnpm --filter oratorium-admin build

FROM node:24-alpine

RUN corepack enable
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/

RUN pnpm install --frozen-lockfile --prod --ignore-scripts \
 && rm -rf /root/.cache

COPY packages/shared/src packages/shared/src
COPY apps/backend/src apps/backend/src
COPY apps/backend/drizzle apps/backend/drizzle
COPY apps/backend/tsconfig.json apps/backend/
COPY --from=builder /app/apps/embed/dist ./apps/embed/dist
COPY --from=builder /app/apps/admin/dist ./apps/admin/dist
COPY LICENSE ./

RUN mkdir -p /data && chown node:node /data
VOLUME /data

USER node

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    EMBED_DIST=/app/apps/embed/dist \
    ADMIN_DIST=/app/apps/admin/dist

ARG BUILD_SHA=unknown
ENV BUILD_SHA=${BUILD_SHA}

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1

WORKDIR /app/apps/backend
CMD ["node", "src/server.ts"]
