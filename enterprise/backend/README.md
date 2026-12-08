# Enterprise API

FastAPI serves administrator sessions and device registration under `/api/v1`. Startup provisions the first administrator and initializes the PostgreSQL tables. PostgreSQL stores password verifiers and digests of session and publisher tokens. The enrollment response returns the publisher credential once.

`POST /internal/publisher/verify` checks the caller's service bearer token and the provided Unit ID and publisher credential. A successful `204` authorizes the credentials. The Enterprise ingress overlay uses this endpoint for RTSP publishing. In optional SEI mode the gate also checks embedded H.264 metadata.
