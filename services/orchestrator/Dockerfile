FROM node:22-alpine AS builder

WORKDIR /app

COPY services/orchestrator/package.json ./
RUN npm install --production=false

COPY packages/shared ./packages/shared
COPY services/orchestrator/ ./

RUN npx tsc

# ── Runtime image ──────────────────────────────────────────
FROM node:22-alpine AS runtime

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

# El directorio config se monta como volumen en docker-compose
CMD ["node", "dist/index.js"]
