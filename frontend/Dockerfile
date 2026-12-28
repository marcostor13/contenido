# Web estática (Astro) servida con nginx. En Coolify: Base Directory /frontend,
# Build Pack Dockerfile, puerto 80.
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Vacía: la API va por el mismo dominio (ver nginx.conf). Astro la incrusta al compilar.
ARG PUBLIC_API_URL=
ENV PUBLIC_API_URL=$PUBLIC_API_URL
RUN npm run build

FROM nginx:1.28-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
