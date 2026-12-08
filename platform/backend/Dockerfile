FROM golang:1.24-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download && go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.5 && go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1
COPY backend/ .
COPY proto/ ./proto/
RUN protoc -I proto --go_out=. --go_opt=module=siteguard --go-grpc_out=. --go-grpc_opt=module=siteguard proto/incident.proto \
    && CGO_ENABLED=0 go test -mod=readonly ./... \
    && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /siteguard .
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata && rm -rf /var/lib/apt/lists/* \
    && mkdir /events && chown 10001:10001 /events
COPY --from=build /siteguard /usr/local/bin/siteguard
USER 10001:10001
ENTRYPOINT ["siteguard"]
