# Microservice iot-capteur — image Node.js minimale (contexte de build : racine du projet)
FROM node:20-alpine
WORKDIR /app/services/iot-capteur
COPY services/iot-capteur/package.json services/iot-capteur/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY proto/ /app/proto/
COPY services/iot-capteur/ ./
ENV NODE_ENV=production
USER node
CMD ["node", "src/capteur.js"]
