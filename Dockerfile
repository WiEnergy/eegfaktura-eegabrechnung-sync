FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY sync.mjs scheduler.mjs compare.mjs diagnose.mjs lib.mjs compare-lib.mjs masterdata.mjs http.mjs safety.mjs ./
USER node
CMD ["node", "sync.mjs"]
