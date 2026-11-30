# Microservice grpc-telemetrie — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/grpc-telemetrie
COPY services/grpc-telemetrie/package.json services/grpc-telemetrie/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY proto/ /app/proto/
COPY services/grpc-telemetrie/ ./
ENV NODE_ENV=production
USER node
EXPOSE 50051
CMD ["node", "src/server.js"]
