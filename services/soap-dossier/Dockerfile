# Microservice soap-dossier — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/soap-dossier
COPY services/soap-dossier/package.json services/soap-dossier/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY services/soap-dossier/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8001
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8001/health || exit 1
CMD ["node", "src/server.js"]
