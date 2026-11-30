# Microservice graphql-dashboard — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/graphql-dashboard
COPY services/graphql-dashboard/package.json services/graphql-dashboard/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY services/graphql-dashboard/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8003
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8003/health || exit 1
CMD ["node", "src/server.js"]
