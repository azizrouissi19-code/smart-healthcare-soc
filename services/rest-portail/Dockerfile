# Microservice rest-portail — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/rest-portail
COPY services/rest-portail/package.json services/rest-portail/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY services/rest-portail/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8002
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8002/health || exit 1
CMD ["node", "src/server.js"]
