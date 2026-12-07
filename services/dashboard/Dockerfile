FROM node:22-alpine AS builder

WORKDIR /app

COPY services/dashboard/package.json ./
RUN npm install

COPY services/dashboard/ ./

RUN npm run build

# ── Runtime image ──────────────────────────────────────────
FROM node:22-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# next build --output standalone genera un servidor Node.js optimizado
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
RUN mkdir -p ./.next/static

CMD ["node", "server.js"]
