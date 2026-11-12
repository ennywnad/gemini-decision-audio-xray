# ── Build the Vite frontend ──
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── Runtime: Express serves dist/ + /api ──
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY --from=build /app/dist ./dist
# Cloud Run injects PORT (default 8080)
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server/index.js"]
