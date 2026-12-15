"""Verify Platform roles against a running, disposable Compose project."""

import argparse
from getpass import getpass
from http.cookiejar import CookieJar
import json
import os
from secrets import token_hex
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener


def client(base):
    opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(method, path, expected, body=None):
        payload = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if payload is not None else {}
        request = Request(base + path, data=payload, headers=headers, method=method)
        try:
            response = opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            if response.code != expected:
                raise AssertionError(f"{method} {path}: expected {expected}, got {response.code}")
            if response.headers.get_content_type() == "image/jpeg":
                return response.read()
            if response.headers.get_content_type() == "application/json":
                return json.load(response)
        return None

    return request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8080")
    parser.add_argument("--alternate-model", choices=("ppe-yolo11", "ppe-yolox"))
    options = parser.parse_args()
    base = options.url.rstrip("/")
    anonymous, admin, user, scoped_admin, managed_user = (client(base) for _ in range(5))
    credentials = {"username": "role-test-" + token_hex(6), "password": token_hex(16)}

    anonymous("GET", "/api/v1/dashboard", 401)
    anonymous("GET", "/live/site/index.m3u8", 401)
    anonymous("POST", "/api/v1/accounts", 401, credentials)
    anonymous("PUT", "/api/v1/active-model", 401, {"modelId": "ppe-yolo11"})
    assert admin("POST", "/api/v1/login", 200, {
        "username": "admin", "password": os.getenv("SITEGUARD_ROLE_TEST_PASSWORD") or getpass("Platform Owner password: "),
    })["role"] == "Owner"
    assert admin("POST", "/api/v1/accounts", 201, credentials)["features"] == ["live", "overview", "cameras", "incidents", "reports", "models", "settings"]
    admin("POST", "/api/v1/accounts", 409, credentials)
    assert user("POST", "/api/v1/login", 200, credentials)["role"] == "User"
    assert user("GET", "/api/v1/session", 200)["role"] == "User"
    blank = user("GET", "/api/v1/dashboard", 200)
    assert all(blank[key] == [] for key in ("cameras", "incidents", "models"))
    assert len(blank["history"]) == 30
    user("GET", "/live/site/index.m3u8", 403)
    user("GET", "/api/v1/incidents/missing/image", 404)
    user("PUT", "/api/v1/settings", 400, {})
    retired = "/api/v1/accounts/" + credentials["username"] + "/features"
    admin("PUT", retired, 404, {"features": []})
    user("GET", "/api/v1/accounts", 403)
    denied = {"username": credentials["username"] + "-denied", "password": credentials["password"]}
    user("POST", "/api/v1/accounts", 403, denied)
    assert denied["username"] not in [a["username"] for a in admin("GET", "/api/v1/accounts", 200)]

    dashboard = admin("GET", "/api/v1/dashboard", 200)
    selected = next(model["id"] for model in dashboard["models"] if model["status"] == "Production")
    body = {"name": "Role test camera", "zone": "Testing"}
    user("POST", "/api/v1/cameras", 403, dict(body, modelId=selected))
    camera = user("POST", "/api/v1/cameras", 200, body)
    path = "/api/v1/cameras/" + camera["id"]
    assert (camera["customer"], camera["group"]) == ("Testing", "")
    saved = user("PATCH", path, 200, {"name": "CAM-01", "customer": "Example Company", "group": "Main Gate"})
    assert (saved["id"], saved["name"], saved["customer"], saved["group"]) == (
        camera["id"], "CAM-01", "Example Company", "Main Gate")
    user("PATCH", path, 400, {"customer": " "})
    assert user("PATCH", path, 200, {"customer": "Other Company"})["group"] == ""
    assert user("PATCH", path, 200, {"group": "Main Hall"})["group"] == "Main Hall"
    user("PATCH", path, 403, {"modelId": selected})
    user("PATCH", path, 403, {"modelId": None})
    dashboard = user("GET", "/api/v1/dashboard", 200)
    assert next(row for row in dashboard["cameras"] if row["id"] == camera["id"])["modelId"] is None
    assert next(row for row in dashboard["cameras"] if row["id"] == camera["id"])["group"] == "Main Hall"
    assert admin("PATCH", path, 200, {"modelId": selected})["modelId"] == selected
    admin_credentials = {"username": "scope-admin-" + token_hex(6), "password": token_hex(16)}
    managed_credentials = {"username": "scope-user-" + token_hex(6), "password": token_hex(16)}
    assert admin("POST", "/api/v1/accounts", 201, {**admin_credentials, "role": "Admin"})["role"] == "Admin"
    assert scoped_admin("POST", "/api/v1/login", 200, admin_credentials)["role"] == "Admin"
    scoped_admin("POST", "/api/v1/accounts", 403, {**managed_credentials, "role": "Admin"})
    scoped_admin("POST", "/api/v1/accounts", 201, managed_credentials)
    assert [a["username"] for a in scoped_admin("GET", "/api/v1/accounts", 200)] == [managed_credentials["username"]]
    managed_user("POST", "/api/v1/login", 200, managed_credentials)
    managed_camera = managed_user("POST", "/api/v1/cameras", 200, {
        "name": "CCTV-000001", "customer": "Example Company", "group": "Main Hall",
    })
    assert managed_camera["group"] == "Main Hall"
    assert managed_camera["unitId"] is None
    managed_path = "/api/v1/cameras/" + managed_camera["id"]
    assert {c["id"] for c in managed_user("GET", "/api/v1/dashboard", 200)["cameras"]} == {managed_camera["id"]}
    assert {c["id"] for c in scoped_admin("GET", "/api/v1/dashboard", 200)["cameras"]} == {managed_camera["id"]}
    assert {camera["id"], managed_camera["id"]} <= {c["id"] for c in admin("GET", "/api/v1/dashboard", 200)["cameras"]}
    assert {c["id"] for c in user("GET", "/api/v1/dashboard", 200)["cameras"]} == {camera["id"]}
    managed_user("PATCH", path, 404, {"status": "Maintenance"})
    managed_user("PATCH", path, 404, {"customer": "Example Company", "group": "Main Gate"})
    scoped_admin("PATCH", path, 404, {"status": "Maintenance"})
    scoped_admin("PATCH", managed_path, 200, {"status": "Maintenance"})
    managed_user("GET", "/live/site/index.m3u8", 403)
    managed_user("GET", "/live/site/segment.mp4", 403)
    rename_path = "/api/v1/account/username"
    new_admin_name = admin_credentials["username"] + "-renamed"
    rename_admin = {"username": new_admin_name, "currentPassword": admin_credentials["password"]}
    anonymous("PUT", rename_path, 401, rename_admin)
    scoped_admin("PUT", rename_path, 403, {**rename_admin, "currentPassword": token_hex(16)})
    scoped_admin("PUT", rename_path, 409, {**rename_admin, "username": managed_credentials["username"]})
    admin_second_session = client(base)
    admin_second_session("POST", "/api/v1/login", 200, admin_credentials)
    scoped_admin("PUT", rename_path, 204, rename_admin)
    scoped_admin("GET", "/api/v1/session", 401)
    admin_second_session("GET", "/api/v1/session", 401)
    scoped_admin("POST", "/api/v1/login", 401, admin_credentials)
    scoped_admin("POST", "/api/v1/login", 200, {**admin_credentials, "username": new_admin_name})
    assert [a["username"] for a in scoped_admin("GET", "/api/v1/accounts", 200)] == [managed_credentials["username"]]
    new_user_name = managed_credentials["username"] + "-renamed"
    managed_user("PUT", rename_path, 204, {"username": new_user_name, "currentPassword": managed_credentials["password"]})
    managed_user("POST", "/api/v1/login", 200, {**managed_credentials, "username": new_user_name})
    assert {c["id"] for c in managed_user("GET", "/api/v1/dashboard", 200)["cameras"]} == {managed_camera["id"]}
    assert {c["id"] for c in scoped_admin("GET", "/api/v1/dashboard", 200)["cameras"]} == {managed_camera["id"]}
    assert [a["username"] for a in scoped_admin("GET", "/api/v1/accounts", 200)] == [new_user_name]
    preferences = admin("GET", "/api/v1/dashboard", 200)["settings"]
    changed = {**preferences, "siteName": "Settings verification", "emailAlerts": not preferences["emailAlerts"]}
    try:
        assert user("PUT", "/api/v1/settings", 200, changed) == changed
        assert admin("GET", "/api/v1/dashboard", 200)["settings"] == changed
    finally:
        admin("PUT", "/api/v1/settings", 200, preferences)
    user("PATCH", path, 200, {"status": "Maintenance"})
    user("PUT", "/api/v1/active-model", 403, {"modelId": options.alternate_model or selected})
    assert selected == next(m["id"] for m in admin("GET", "/api/v1/dashboard", 200)["models"] if m["status"] == "Production")
    admin("PUT", "/api/v1/active-model", 400, {"modelId": "unknown"})
    admin("PUT", "/api/v1/active-model", 200, {"modelId": selected})
    if options.alternate_model:
        if options.alternate_model == selected:
            raise ValueError("--alternate-model must differ from the currently selected model")
        try:
            admin("PUT", "/api/v1/active-model", 200, {"modelId": options.alternate_model})
            assert options.alternate_model == next(
                m["id"] for m in admin("GET", "/api/v1/dashboard", 200)["models"] if m["status"] == "Production"
            )
        finally:
            admin("PUT", "/api/v1/active-model", 200, {"modelId": selected})
    other_session = client(base)
    other_session("POST", "/api/v1/login", 200, credentials)
    new_password = token_hex(16)
    password_path = "/api/v1/account/password"
    anonymous("PUT", password_path, 401, {"currentPassword": credentials["password"], "newPassword": new_password})
    user("PUT", password_path, 403, {"currentPassword": token_hex(16), "newPassword": new_password})
    user("PUT", password_path, 204, {"currentPassword": credentials["password"], "newPassword": new_password})
    other_session("GET", "/api/v1/session", 401)
    user("GET", "/api/v1/session", 401)
    user("POST", "/api/v1/login", 401, credentials)
    user("POST", "/api/v1/login", 200, {**credentials, "password": new_password})
    user("DELETE", "/api/v1/session", 204)
    print("Platform role checks passed.")


if __name__ == "__main__":
    main()
