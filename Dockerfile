FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY data/ndr_events.jsonl ./data/ndr_events.jsonl
COPY data/sample_conversations.jsonl ./data/sample_conversations.jsonl
EXPOSE 3001
CMD ["node", "dist-server/index.js"]
