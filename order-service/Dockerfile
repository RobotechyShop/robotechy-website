FROM node:22-alpine
WORKDIR /app/order-service
ENV NODE_ENV=production PAYMENTS_STATUS_PATH=/run/payment-status/payments-status.json
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p data /run/payment-status && chown 21031:21031 data /run/payment-status
COPY lib/ ./lib/
COPY index.js expired.mjs ./
VOLUME ["/app/order-service/data"]
USER 21031:21031
CMD ["node", "index.js"]
