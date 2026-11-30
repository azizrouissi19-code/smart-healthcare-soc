# Microservice orchestrateur — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/orchestrateur
COPY services/orchestrateur/package.json services/orchestrateur/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY proto/ /app/proto/
COPY services/orchestrateur/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8004
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8004/health || exit 1
CMD ["node", "src/server.js"]
