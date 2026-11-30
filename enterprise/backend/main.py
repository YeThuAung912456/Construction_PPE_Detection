import hashlib
from contextlib import asynccontextmanager
from hmac import compare_digest
from os import environ
from pathlib import Path
from secrets import token_bytes, token_urlsafe
from typing import Annotated

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, StringConstraints
from psycopg.rows import dict_row

UNIT_ID = Annotated[str, StringConstraints(pattern=r"^CCTV-[0-9]{6}$")]
SECRET = Annotated[str, StringConstraints(min_length=1, max_length=256)]
bearing = HTTPBearer(auto_error=False)
Auth = Annotated[HTTPAuthorizationCredentials | None, Depends(bearing)]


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
    with database() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(73629401)")
        connection.execute(Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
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
    unit_id: UNIT_ID
    password: SECRET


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
    return {"token": token}


@app.delete("/api/v1/session", status_code=204, response_class=Response)
def logout(token: Annotated[bytes, Depends(session_token)]):
    with database() as connection:
        connection.execute("DELETE FROM app_session WHERE token_hash=%s", (token,))
    return Response(status_code=204)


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


@app.post("/internal/publisher/verify", status_code=204, response_class=Response, include_in_schema=False)
def verify_publisher(request: PublisherCheck, auth: Auth):
    if auth is None or len(auth.credentials) > 256 or not compare_digest(
        digest(auth.credentials), digest(environ["INGRESS_TOKEN"])
    ):
        raise HTTPException(403, "Publisher rejected")
    with database() as connection:
        row = connection.execute(
            "SELECT publisher_hash FROM device WHERE unit_id=%s AND enabled", (request.unit_id,)
        ).fetchone()
    if row is None or not compare_digest(digest(request.password), row["publisher_hash"]):
        raise HTTPException(403, "Publisher rejected")
    return Response(status_code=204)
