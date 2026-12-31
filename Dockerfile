FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# The website includes only the public archive and restore tooling.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g serve@14.2.4
COPY order-service/package*.json ./order-service/
RUN cd order-service && npm ci --omit=dev --ignore-scripts
COPY order-service/archiver.js order-service/restore.js ./order-service/
COPY order-service/lib/archive*.js order-service/lib/backupTarball.js order-service/lib/catalogSnapshot.js order-service/lib/eventArchive.js order-service/lib/restorePlan.js ./order-service/lib/
COPY --from=builder /app/dist ./dist
COPY docker-entrypoint.sh public-status.mjs ./
RUN mkdir -p /data/backups
EXPOSE 3000
ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
