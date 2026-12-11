# Stage 1: Build Multiplayer Server & WebGPU Studio Bundle
FROM node:24-bookworm-slim AS builder

WORKDIR /app
COPY package*.json ./
COPY web/package*.json ./web/

RUN npm ci && npm --prefix web ci

COPY tsconfig.json ./
COPY src ./src
COPY web ./web

RUN npm run build

# Stage 2: Production Node 24 Runtime (Native SQLite WAL + Binary WebSocket Hub)
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4420
ENV VEKTORSPACE_DATA_DIR=/data/.vektorspace

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web/dist ./web/dist

RUN mkdir -p /data/.vektorspace
EXPOSE 4420

CMD ["node", "--no-warnings", "dist/cli.js"]
