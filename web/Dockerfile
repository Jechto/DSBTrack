FROM golang:1.26-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff AS build
WORKDIR /src
COPY api/main.go .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /api main.go

FROM node:22-alpine AS analytics
WORKDIR /app/api
COPY --from=build /api /usr/local/bin/api
COPY --chmod=644 api/*.js api/*.cjs ./
COPY --chmod=644 map/departures.json.gz map/history-feed.js map/planner.js map/chances.js map/links.js ../map/
RUN chmod 755 /app/map
USER node
RUN node -e "require('./model.cjs'); require('fs').accessSync('../map/departures.json.gz', require('fs').constants.R_OK)"
ENTRYPOINT ["/usr/local/bin/api"]

FROM nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
COPY --chmod=644 default.conf /etc/nginx/conf.d/default.conf
COPY --chmod=644 index.html /usr/share/nginx/html/index.html
COPY map/ /usr/share/nginx/html/map/
