FROM golang:1.26-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN mkdir -p /output/public
ENV CGO_ENABLED=0 GOMAXPROCS=2
RUN go test ./... && go build -trimpath -ldflags="-s -w" -o /ingest .

FROM scratch
COPY --from=build --chown=10001:10001 /output /output
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /ingest /ingest
USER 10001:10001
ENTRYPOINT ["/ingest"]
