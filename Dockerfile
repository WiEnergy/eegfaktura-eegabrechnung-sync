FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY sync.mjs mapping.mjs ./
USER node
CMD ["node","sync.mjs"]
