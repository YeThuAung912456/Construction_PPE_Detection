FROM node:22-alpine AS build
WORKDIR /dashboard
COPY frontend/dashboard/package*.json ./
RUN npm ci
COPY frontend/dashboard/ .
ENV VITE_DATA_MODE=api VITE_API_BASE_URL=/api/v1
RUN npm run build
FROM nginx:1.28-alpine
COPY platform/deploy/nginx.conf /etc/nginx/templates/default.conf.template
COPY platform/deploy/resolver.envsh /docker-entrypoint.d/15-container-resolver.envsh
RUN chmod +x /docker-entrypoint.d/15-container-resolver.envsh
COPY --from=build /dashboard/dist/ /usr/share/nginx/html/
EXPOSE 8080
