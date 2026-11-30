# Microservice gateway — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/gateway
COPY services/gateway/package.json services/gateway/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY proto/ /app/proto/
COPY services/soap-dossier/wsdl/ /app/services/soap-dossier/wsdl/
COPY services/graphql-dashboard/schema.graphql /app/services/graphql-dashboard/
COPY services/rest-portail/openapi.yaml /app/services/rest-portail/
COPY services/gateway/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8080/ || exit 1
CMD ["node", "src/server.js"]
