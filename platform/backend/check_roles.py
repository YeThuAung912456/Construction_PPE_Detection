"""Verify Platform roles against a running, disposable Compose project."""

import argparse
from getpass import getpass
from http.cookiejar import CookieJar
import json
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
    anonymous, admin, user = (client(base) for _ in range(3))
    credentials = {"username": "role-test-" + token_hex(6), "password": token_hex(16)}

    anonymous("GET", "/api/v1/dashboard", 401)
    anonymous("GET", "/live/site/index.m3u8", 401)
    anonymous("POST", "/api/v1/accounts", 401, credentials)
    anonymous("PUT", "/api/v1/active-model", 401, {"modelId": "ppe-yolo11"})
    assert admin("POST", "/api/v1/login", 200, {
        "username": "admin", "password": getpass("Platform Admin password: "),
    })["role"] == "Admin"
    assert admin("POST", "/api/v1/accounts", 201, credentials)["role"] == "User"
    admin("POST", "/api/v1/accounts", 409, credentials)
    assert user("POST", "/api/v1/login", 200, credentials)["role"] == "User"
    assert user("GET", "/api/v1/session", 200)["role"] == "User"
    user("GET", "/api/v1/dashboard", 200)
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
    user("PATCH", path, 403, {"modelId": selected})
    user("PATCH", path, 403, {"modelId": None})
    dashboard = user("GET", "/api/v1/dashboard", 200)
    assert next(row for row in dashboard["cameras"] if row["id"] == camera["id"])["modelId"] is None
    assert admin("PATCH", path, 200, {"modelId": selected})["modelId"] == selected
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
    user("DELETE", "/api/v1/session", 204)
    user("GET", "/api/v1/session", 401)
    print("Platform role checks passed.")


if __name__ == "__main__":
    main()
