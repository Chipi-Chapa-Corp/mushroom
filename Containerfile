FROM oven/bun:1-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src

RUN bun run build

FROM oven/bun:1-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src
COPY --from=builder /app/dist ./dist

RUN mkdir -p /data && chown -R bun:bun /app /data

USER bun

ENV NODE_ENV=production
ENV PORT=3000
ENV MUSHROOM_DATA_DIR=/data
ENV MUSHROOM_DIST_DIR=/app/dist

EXPOSE 3000

CMD ["bun", "run", "src/server/index.ts"]
