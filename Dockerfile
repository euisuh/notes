FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY public/ public/
RUN npm run build

FROM nginx:alpine
ENV NOTES_TRUSTED_PROXY=unix: NGINX_ENVSUBST_FILTER=^NOTES_TRUSTED_PROXY$
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY security_headers.conf /etc/nginx/security_headers.conf

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/credential >/dev/null 2>&1 || exit 1
