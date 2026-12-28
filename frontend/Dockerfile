# Web estática (Astro) servida con nginx. En Coolify: Base Directory /frontend,
# Build Pack Dockerfile, puerto 80.
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Astro la incrusta al compilar: si cambia, hay que volver a desplegar.
ARG PUBLIC_API_URL=https://apicontent.marcostorresalarcon.com
ENV PUBLIC_API_URL=$PUBLIC_API_URL
RUN npm run build

FROM nginx:1.28-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
