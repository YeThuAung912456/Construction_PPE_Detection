# SiteGuard Enterprise

This is a separate FastAPI, Next.js, and PostgreSQL application for the requirements in the Enterprise specification. The first milestone provides administrator sign-in, persistent Unit ID registration, and an internal publisher credential check. Cameras are registered by Unit ID and name.

## Launch on Windows

From the repository root, copy `enterprise/.env.example` to `enterprise/.env`. Set a database password, an administrator password of at least 16 characters, and a separate random ingress token of at least 32 characters. The administrator password initializes a new database. Editing the environment file will not rotate an existing account password.

```powershell
docker compose --env-file enterprise/.env -f enterprise/compose.yaml up --build -d
```

Open [SiteGuard Enterprise](http://127.0.0.1:8180/). Sign in, register a camera such as `CCTV-000001`, and save the generated publisher password in your device credential store. The password is displayed at registration and stored as a hash.

## Implementation status

The database and FastAPI are internal to this Compose network. The dashboard publishes on loopback. Its proxy exposes `/api/v1`. The internal ingress endpoint verifies registered publisher credentials using a separate service token. This endpoint has yet to be connected to the RTSP ingress and SEI validation session, which must both approve a publisher before video distribution. [Next.js rewrites documentation](https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites)

Outbound publisher integration, authorized HLS, YOLO event ingestion, snapshots, retention, firmware validation, and the 50-camera capacity test remain pending for the Enterprise stack. The existing SiteGuard deployment remains separate.

## Verification

After building the containers, run `python enterprise/tests/check_registry.py` from the repository root. It uses a disposable Compose project and database to check access control, device credentials, duplicate IDs, session revocation, and persistence after restart.

See [API and database](backend/README.md) and [dashboard](frontend/README.md) for module details.
