"""Customer-scoped provisioning for outbound media channels."""

import hashlib
import logging
from hmac import compare_digest
from secrets import token_urlsafe
from typing import Annotated, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, StringConstraints

NAME = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
UNIT = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
Protocol = Literal["rtsp", "rtmp", "srt"]
logger = logging.getLogger("uvicorn.error")


class Named(BaseModel):
    name: NAME


class Device(Named):
    site_id: UUID
    unit_id: UNIT
    kind: Literal["CCTV", "NVR"]
    manufacturer: NAME
    model: NAME
    firmware: NAME


class ChannelIdentity(BaseModel):
    unit_id: UNIT | None = None


class Channel(Named, ChannelIdentity):
    number: int = Field(ge=1, le=256)
    protocol: Protocol


class IngestSelection(BaseModel):
    enabled: bool


class PlatformDevice(Named):
    request_id: UUID
    account_id: UUID
    customer: NAME
    group: NAME = "Default"
    kind: Literal["CCTV", "NVR"]
    protocol: Protocol
    channels: int = Field(ge=1, le=16)


def platform_registry_routes(database, management_auth):
    router = APIRouter(prefix="/internal/platform", dependencies=[Depends(management_auth)], include_in_schema=False)

    @router.post("/devices", status_code=201)
    def provision(device: PlatformDevice, response: Response):
        if device.kind == "CCTV" and device.channels != 1:
            raise HTTPException(422, "A CCTV uses one channel")
        device_id = uuid4()
        device_unit = device.kind + "-" + device_id.hex[:16].upper()
        channels = []
        try:
            with database() as connection:
                customer_id = connection.execute(
                    "INSERT INTO registry_customer(name) VALUES (%s) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id",
                    (device.customer,),
                ).fetchone()["id"]
                site_id = connection.execute(
                    "INSERT INTO registry_site(customer_id,name) VALUES (%s,%s) "
                    "ON CONFLICT (customer_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id",
                    (customer_id, device.group),
                ).fetchone()["id"]
                device_row = connection.execute(
                    "INSERT INTO registry_device(id,customer_id,site_id,unit_id,name,kind,manufacturer,model,firmware,"
                    "platform_account_id,provisioning_request_id) VALUES (%s,%s,%s,%s,%s,%s,'','','',%s,%s) "
                    "ON CONFLICT (provisioning_request_id) DO NOTHING RETURNING id",
                    (device_id, customer_id, site_id, device_unit, device.name, device.kind, device.account_id, device.request_id),
                ).fetchone()
                if device_row is None:
                    raise HTTPException(409, "This request has already created a device")
                for number in range(1, device.channels + 1):
                    channel_id = uuid4()
                    unit = device_unit if device.kind == "CCTV" else "CAM-" + channel_id.hex[:16].upper()
                    name = device.name if device.kind == "CCTV" else f"{device.name} CH{number:02d}"
                    row = connection.execute(
                        "INSERT INTO registry_channel(id,customer_id,device_id,number,unit_id,name,protocol,ingest_enabled_at) "
                        "VALUES (%s,%s,%s,%s,%s,%s,%s,now()) RETURNING id,number,unit_id,name,protocol",
                        (channel_id, customer_id, device_id, number, unit, name, device.protocol),
                    ).fetchone()
                    audit(connection, customer_id, channel_id, "platform_channel_created", current=unit)
                    channels.append({**public_channel(row), **credential(connection, customer_id, channel_id)})
        except psycopg.Error as error:
            logger.error("enterprise.registry platform_provision database_error=%s; check database connectivity and schema",
                         error.sqlstate or type(error).__name__)
            raise HTTPException(503, "Provisioning could not be completed") from None
        response.headers["Cache-Control"] = "no-store"
        return {"device_unit_id": device_unit, "kind": device.kind, "channels": channels}

    @router.post("/channels/{channel_id}/credential")
    def rotate(channel_id: UUID, response: Response):
        try:
            with database() as connection:
                row = connection.execute(
                    "SELECT c.id,c.customer_id,c.number,c.unit_id,c.name,c.protocol,d.unit_id AS device_unit_id,d.kind "
                    "FROM registry_channel c JOIN registry_device d ON d.id=c.device_id "
                    "WHERE c.id=%s FOR UPDATE OF c", (channel_id,),
                ).fetchone()
                if row is None:
                    raise HTTPException(404, "Channel not found")
                issued = credential(connection, row.pop("customer_id"), channel_id)
        except psycopg.Error as error:
            logger.error("enterprise.registry platform_rotate channel=%s database_error=%s",
                         channel_id, error.sqlstate or type(error).__name__)
            raise HTTPException(503, "Credential rotation could not be completed") from None
        response.headers["Cache-Control"] = "no-store"
        device_unit, kind = row.pop("device_unit_id"), row.pop("kind")
        return {"device_unit_id": device_unit, "kind": kind, "channels": [{**public_channel(row), **issued}]}

    return router


def stream_id(channel_id):
    return "CH-" + channel_id.hex


def lookup_channel(connection, customer_id, channel_id, *, lock=False):
    row = connection.execute(
        "SELECT id,device_id,number,unit_id,name,protocol FROM registry_channel WHERE customer_id=%s AND id=%s"
        + (" FOR UPDATE" if lock else ""), (customer_id, channel_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Channel not found for this customer")
    return row


def audit(connection, customer_id, channel_id, operation, previous=None, current=None):
    connection.execute(
        "INSERT INTO registry_audit(customer_id,channel_id,operation,previous_unit_id,current_unit_id) "
        "VALUES (%s,%s,%s,%s,%s)", (customer_id, channel_id, operation, previous, current),
    )


def credential(connection, customer_id, channel_id):
    password = token_urlsafe(32)
    connection.execute(
        "UPDATE registry_credential SET revoked_at=now() WHERE channel_id=%s AND revoked_at IS NULL", (channel_id,),
    )
    row = connection.execute(
        "INSERT INTO registry_credential(channel_id,secret_hash) VALUES (%s,%s) RETURNING id",
        (channel_id, hashlib.sha256(password.encode()).digest()),
    ).fetchone()
    audit(connection, customer_id, channel_id, "credential_issued")
    return {"credential_id": row["id"], "publisher_password": password}


def verify_channel(connection, channel_id, password, protocol):
    row = connection.execute(
        "SELECT c.protocol,k.secret_hash FROM registry_channel c JOIN registry_credential k ON k.channel_id=c.id "
        "WHERE c.id=%s AND k.revoked_at IS NULL", (channel_id,),
    ).fetchone()
    return bool(row and row["protocol"] == protocol and
                compare_digest(row["secret_hash"], hashlib.sha256(password.encode()).digest()))


def public_channel(row):
    return {**row, "stream_id": stream_id(row["id"])}


def registry_routes(database, session_token):
    router = APIRouter(prefix="/api/v2", dependencies=[Depends(session_token)])

    def insert(connection, operation, query, params):
        try:
            return connection.execute(query, params).fetchone()
        except psycopg.errors.UniqueViolation:
            raise HTTPException(409, "Name, Unit ID or channel number is already in use") from None
        except psycopg.errors.ForeignKeyViolation:
            raise HTTPException(404, "Parent resource not found for this customer") from None
        except psycopg.Error as error:
            logger.error("enterprise.registry %s database_error=%s; check database connectivity and migrations",
                         operation, error.sqlstate or type(error).__name__)
            raise HTTPException(503, "Registry database operation failed. Check API logs.") from None

    @router.get("/customers")
    def customers():
        with database() as connection:
            return connection.execute("SELECT id,name FROM registry_customer ORDER BY name").fetchall()

    @router.post("/customers", status_code=201)
    def create_customer(customer: Named):
        with database() as connection:
            return insert(connection, "create_customer", "INSERT INTO registry_customer(name) VALUES (%s) RETURNING id,name", (customer.name,))

    @router.post("/customers/{customer_id}/sites", status_code=201)
    def create_site(customer_id: UUID, site: Named):
        with database() as connection:
            return insert(connection, "create_site", "INSERT INTO registry_site(customer_id,name) VALUES (%s,%s) RETURNING id,name",
                          (customer_id, site.name))

    @router.get("/customers/{customer_id}/inventory")
    def inventory(customer_id: UUID):
        with database() as connection:
            return {
                "sites": connection.execute("SELECT id,name FROM registry_site WHERE customer_id=%s ORDER BY name", (customer_id,)).fetchall(),
                "devices": connection.execute(
                    "SELECT id,site_id,unit_id,name,kind,manufacturer,model,firmware FROM registry_device WHERE customer_id=%s ORDER BY unit_id",
                    (customer_id,),
                ).fetchall(),
                "channels": [public_channel(row) for row in connection.execute(
                    "SELECT c.id,c.device_id,c.number,c.unit_id,c.name,c.protocol,"
                    "c.ingest_enabled_at IS NOT NULL AS ingest_enabled,"
                    "EXISTS(SELECT 1 FROM registry_credential k WHERE k.channel_id=c.id AND k.revoked_at IS NULL) AS has_credential "
                    "FROM registry_channel c WHERE c.customer_id=%s ORDER BY c.device_id,c.number", (customer_id,),
                ).fetchall()],
            }

    @router.post("/customers/{customer_id}/devices", status_code=201)
    def create_device(customer_id: UUID, device: Device):
        with database() as connection:
            return insert(connection, "create_device",
                          "INSERT INTO registry_device(customer_id,site_id,unit_id,name,kind,manufacturer,model,firmware) "
                          "VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id,unit_id",
                          (customer_id, device.site_id, device.unit_id, device.name, device.kind,
                           device.manufacturer, device.model, device.firmware))

    @router.post("/customers/{customer_id}/devices/{device_id}/channels", status_code=201)
    def create_channel(customer_id: UUID, device_id: UUID, channel: Channel, response: Response):
        with database() as connection:
            device = connection.execute("SELECT kind FROM registry_device WHERE customer_id=%s AND id=%s",
                                        (customer_id, device_id)).fetchone()
            if not device:
                raise HTTPException(404, "Device not found for this customer")
            if device["kind"] == "CCTV" and channel.number != 1:
                raise HTTPException(422, "A CCTV uses channel 1")
            row = insert(connection, "create_channel",
                         "INSERT INTO registry_channel(customer_id,device_id,number,unit_id,name,protocol) "
                         "VALUES (%s,%s,%s,%s,%s,%s) RETURNING id,device_id,number,unit_id,name,protocol",
                         (customer_id, device_id, channel.number, channel.unit_id or "CAM-" + token_urlsafe(12),
                          channel.name, channel.protocol))
            audit(connection, customer_id, row["id"], "channel_created", current=row["unit_id"])
            issued = credential(connection, customer_id, row["id"])
        response.headers["Cache-Control"] = "no-store"
        return {**public_channel(row), **issued}

    @router.patch("/customers/{customer_id}/channels/{channel_id}")
    def rename_channel(customer_id: UUID, channel_id: UUID, change: ChannelIdentity):
        if not change.unit_id:
            raise HTTPException(422, "Unit ID is required")
        with database() as connection:
            row = lookup_channel(connection, customer_id, channel_id, lock=True)
            updated = insert(connection, "rename_channel", "UPDATE registry_channel SET unit_id=%s WHERE id=%s RETURNING unit_id",
                             (change.unit_id, channel_id))
            audit(connection, customer_id, channel_id, "unit_id_changed", row["unit_id"], updated["unit_id"])
        return public_channel({**row, **updated})

    @router.post("/customers/{customer_id}/channels/{channel_id}/credential")
    def rotate(customer_id: UUID, channel_id: UUID, response: Response):
        with database() as connection:
            row = lookup_channel(connection, customer_id, channel_id, lock=True)
            issued = credential(connection, customer_id, channel_id)
        response.headers["Cache-Control"] = "no-store"
        return {**public_channel(row), **issued}

    @router.put("/customers/{customer_id}/channels/{channel_id}/ingest")
    def select_ingest(customer_id: UUID, channel_id: UUID, selection: IngestSelection):
        with database() as connection:
            row = lookup_channel(connection, customer_id, channel_id, lock=True)
            if selection.enabled and not connection.execute(
                "SELECT 1 FROM registry_credential WHERE channel_id=%s AND revoked_at IS NULL", (channel_id,),
            ).fetchone():
                raise HTTPException(409, "Generate a publisher credential before enabling live ingest")
            change = connection.execute(
                "UPDATE registry_channel SET ingest_enabled_at=CASE WHEN %s THEN now() ELSE NULL END "
                "WHERE id=%s AND (ingest_enabled_at IS NOT NULL) <> %s",
                (selection.enabled, channel_id, selection.enabled),
            )
            if change.rowcount:
                audit(connection, customer_id, channel_id, "ingest_enabled" if selection.enabled else "ingest_disabled")
        return {**public_channel(row), "ingest_enabled": selection.enabled}

    @router.delete("/customers/{customer_id}/channels/{channel_id}/credential", status_code=204)
    def revoke(customer_id: UUID, channel_id: UUID):
        with database() as connection:
            lookup_channel(connection, customer_id, channel_id, lock=True)
            change = connection.execute(
                "UPDATE registry_credential SET revoked_at=now() WHERE channel_id=%s AND revoked_at IS NULL", (channel_id,),
            )
            if change.rowcount:
                audit(connection, customer_id, channel_id, "credential_revoked")
            connection.execute("UPDATE registry_channel SET ingest_enabled_at=NULL WHERE id=%s", (channel_id,))
        return Response(status_code=204)

    return router
