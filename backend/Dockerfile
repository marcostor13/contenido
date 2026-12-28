# API y edición de video. En Coolify: Base Directory /backend, puerto 3000 y un volumen
# persistente en /data (ahí viven los videos).
FROM ubuntu:24.04
# ffmpeg con libass, y las fuentes que ofrecen los estilos (api/lib/studio/styles.js).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg fontconfig fonts-dejavu-core fonts-inter fonts-montserrat && rm -rf /var/lib/apt/lists/*
COPY --from=node:22-slim /usr/local /usr/local
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production MEDIA_DIR=/data
EXPOSE 3000
CMD ["node", "server.js"]
