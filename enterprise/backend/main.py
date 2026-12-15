import hashlib
import logging
from contextlib import asynccontextmanager
from hmac import compare_digest
from os import environ
from pathlib import Path
from secrets import token_bytes, token_urlsafe
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, StringConstraints
from psycopg.rows import dict_row
from registry import Protocol, platform_registry_routes, registry_routes, stream_id, verify_channel

UNIT_ID = Annotated[str, StringConstraints(pattern=r"^CCTV-[0-9]{6}$")]
SECRET = Annotated[str, StringConstraints(min_length=1, max_length=256)]
bearing = HTTPBearer(auto_error=False)
Auth = Annotated[HTTPAuthorizationCredentials | None, Depends(bearing)]
logger = logging.getLogger("uvicorn.error")


def digest(value: str) -> bytes:
    return hashlib.sha256(value.encode()).digest()


def password_hash(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600_000)


def database():
    return psycopg.connect(connect_timeout=5, row_factory=dict_row)


@asynccontextmanager
async def lifespan(_app):
    password, ingress = environ["ADMIN_PASSWORD"], environ["INGRESS_TOKEN"]
    if not 16 <= len(password) <= 256 or not 32 <= len(ingress) <= 256:
        raise RuntimeError("Set a 16–256 character admin password and a 32–256 character ingress token.")
    management = environ.get("REGISTRY_MANAGEMENT_TOKEN", "")
    if management and (not 32 <= len(management) <= 256 or management == ingress):
        raise RuntimeError("Set a distinct 32–256 character Registry management token.")
    with database() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(73629401)")
        connection.execute(Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
        connection.execute(Path(__file__).with_name("registry.sql").read_text(encoding="utf-8"))
        if not connection.execute("SELECT 1 FROM app_user WHERE username='admin'").fetchone():
            salt = token_bytes(32)
            connection.execute("INSERT INTO app_user VALUES ('admin', %s, %s)", (salt, password_hash(password, salt)))
    yield


app = FastAPI(title="SiteGuard Enterprise", lifespan=lifespan)


class Login(BaseModel):
    password: SECRET


class RegisterDevice(BaseModel):
    unit_id: UNIT_ID
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class PublisherCheck(BaseModel):
    unit_id: Annotated[str, StringConstraints(pattern=r"^(CCTV-[0-9]{6}|CH-[0-9a-f]{32})$")]
    password: SECRET
    protocol: Protocol | None = None


def session_token(auth: Auth) -> bytes:
    if auth is None or len(auth.credentials) > 256:
        raise HTTPException(401, "Sign in required")
    token = digest(auth.credentials)
    with database() as connection:
        row = connection.execute(
            "SELECT 1 FROM app_session WHERE token_hash=%s AND expires_at > now()", (token,)
        ).fetchone()
    if row is None:
        raise HTTPException(401, "Session expired")
    return token


@app.get("/api/v1/health")
def health():
    with database() as connection:
        connection.execute("SELECT 1")
    return {"status": "ok"}


@app.post("/api/v1/session")
def login(request: Login, response: Response):
    with database() as connection:
        row = connection.execute("SELECT salt,password_hash FROM app_user WHERE username='admin'").fetchone()
        if row is None or not compare_digest(password_hash(request.password, row["salt"]), row["password_hash"]):
            raise HTTPException(401, "Invalid password")
        token = token_urlsafe(32)
        connection.execute("DELETE FROM app_session WHERE expires_at <= now()")
        connection.execute(
            "INSERT INTO app_session VALUES (%s, 'admin', now() + interval '8 hours')", (digest(token),)
        )
    response.headers["Cache-Control"] = "no-store"
    return {"token": token, "rtmp_origin": environ.get("RTMP_ORIGIN", "")}


@app.delete("/api/v1/session", status_code=204, response_class=Response)
def logout(token: Annotated[bytes, Depends(session_token)]):
    with database() as connection:
        connection.execute("DELETE FROM app_session WHERE token_hash=%s", (token,))
    return Response(status_code=204)


app.include_router(registry_routes(database, session_token))


def management_token(auth: Auth):
    expected = environ.get("REGISTRY_MANAGEMENT_TOKEN", "")
    if len(expected) < 32 or auth is None or len(auth.credentials) > 256 or not compare_digest(
        digest(auth.credentials), digest(expected)
    ):
        raise HTTPException(403, "Platform management request rejected")


app.include_router(platform_registry_routes(database, management_token))


@app.get("/api/v1/devices", dependencies=[Depends(session_token)])
def devices():
    with database() as connection:
        return connection.execute("SELECT unit_id,name,enabled FROM device ORDER BY unit_id").fetchall()


@app.post("/api/v1/devices", status_code=201, dependencies=[Depends(session_token)])
def register(device: RegisterDevice, response: Response):
    password = token_urlsafe(32)
    with database() as connection:
        row = connection.execute(
            "INSERT INTO device(unit_id,name,publisher_hash) VALUES (%s,%s,%s) "
            "ON CONFLICT DO NOTHING RETURNING unit_id,name,enabled",
            (device.unit_id, device.name, digest(password)),
        ).fetchone()
    if row is None:
        raise HTTPException(409, "Unit ID already registered")
    response.headers["Cache-Control"] = "no-store"
    return {**row, "publisher_password": password}


@app.post("/api/v1/devices/{unit_id}/publisher-password", dependencies=[Depends(session_token)])
def rotate_publisher_password(unit_id: UNIT_ID, response: Response):
    password = token_urlsafe(32)
    try:
        with database() as connection:
            row = connection.execute(
                "UPDATE device SET publisher_hash=%s WHERE unit_id=%s RETURNING unit_id",
                (digest(password), unit_id),
            ).fetchone()
    except psycopg.Error as error:
        logger.error(
            "enterprise.registry rotate_publisher_password unit=%s database_error=%s; check database connectivity and device table",
            unit_id, error.sqlstate or type(error).__name__,
        )
        raise HTTPException(503, "Could not generate a publisher password. Check the Registry API logs.") from None
    if row is None:
        raise HTTPException(404, "Unit ID is not registered")
    response.headers["Cache-Control"] = "no-store"
    return {**row, "publisher_password": password}


@app.post("/internal/publisher/verify", status_code=204, response_class=Response, include_in_schema=False)
def verify_publisher(request: PublisherCheck, auth: Auth):
    if auth is None or len(auth.credentials) > 256 or not compare_digest(
        digest(auth.credentials), digest(environ["INGRESS_TOKEN"])
    ):
        raise HTTPException(403, "Publisher rejected")
    with database() as connection:
        if request.unit_id.startswith("CH-"):
            if not verify_channel(connection, UUID(hex=request.unit_id[3:]), request.password, request.protocol):
                raise HTTPException(403, "Publisher rejected")
            return Response(status_code=204)
        row = connection.execute(
            "SELECT publisher_hash FROM device WHERE unit_id=%s AND enabled", (request.unit_id,)
        ).fetchone()
    if row is None or not compare_digest(digest(request.password), row["publisher_hash"]):
        raise HTTPException(403, "Publisher rejected")
    return Response(status_code=204)


@app.get("/internal/channels/{channel_id}", include_in_schema=False)
def channel_metadata(channel_id: UUID, auth: Auth):
    if auth is None or len(auth.credentials) > 256 or not compare_digest(
        digest(auth.credentials), digest(environ["INGRESS_TOKEN"])
    ):
        raise HTTPException(403, "Channel lookup rejected")
    with database() as connection:
        row = connection.execute(
            "SELECT c.unit_id,c.name,t.name AS customer,s.name AS site FROM registry_channel c "
            "JOIN registry_device d ON (d.customer_id,d.id)=(c.customer_id,c.device_id) "
            "JOIN registry_customer t ON t.id=c.customer_id "
            "JOIN registry_site s ON (s.customer_id,s.id)=(d.customer_id,d.site_id) WHERE c.id=%s",
            (channel_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(404, "Channel not registered")
    return row


@app.get("/internal/channels", include_in_schema=False)
def ingest_channels(auth: Auth):
    if auth is None or len(auth.credentials) > 256 or not compare_digest(
        digest(auth.credentials), digest(environ["INGRESS_TOKEN"])
    ):
        raise HTTPException(403, "Channel lookup rejected")
    with database() as connection:
        channels = connection.execute(
            "SELECT c.id,c.unit_id,c.name,t.name AS customer,s.name AS site,d.platform_account_id FROM registry_channel c "
            "JOIN registry_device d ON (d.customer_id,d.id)=(c.customer_id,c.device_id) "
            "JOIN registry_customer t ON t.id=c.customer_id "
            "JOIN registry_site s ON (s.customer_id,s.id)=(d.customer_id,d.site_id) "
            "WHERE c.ingest_enabled_at IS NOT NULL AND EXISTS (SELECT 1 FROM registry_credential k "
            "WHERE k.channel_id=c.id AND k.revoked_at IS NULL) "
            "ORDER BY c.ingest_enabled_at,c.id LIMIT 16"
        ).fetchall()
    return [{**row, "stream_id": stream_id(row["id"])} for row in channels]
