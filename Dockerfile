FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libredwg-tools python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm ci
COPY frontend/ ./frontend/
RUN cd frontend && CI=false npm run build
COPY backend/package*.json ./backend/
RUN cd backend && npm ci --omit=dev
COPY backend/ ./backend/
COPY scripts/ ./scripts/
WORKDIR /app/backend
ENV NODE_ENV=production
EXPOSE 10000
CMD ["node", "backend-v3-enhanced.js"]
