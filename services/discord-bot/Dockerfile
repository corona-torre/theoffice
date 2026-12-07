FROM node:22-alpine AS builder

WORKDIR /app

COPY services/discord-bot/package.json ./
RUN npm install --production=false

COPY services/discord-bot/ ./

RUN npx tsc

# ── Runtime image ──────────────────────────────────────────
FROM node:22-alpine AS runtime

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

CMD ["node", "dist/index.js"]
