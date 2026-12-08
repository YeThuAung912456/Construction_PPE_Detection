# Platform roles and permissions

These rules apply to the SiteGuard Platform dashboard and its API.

| Action | Admin | User |
| --- | --- | --- |
| Create or activate a User account | Allowed | Denied |
| Select or change the active AI model | Allowed | Denied |
| Assign or change a camera's AI model | Allowed | Denied |

- New accounts created through **User Accounts** receive the User role and can sign in immediately. Creating an account requires an authenticated Admin. Self-registration is disabled.
- The backend checks the authenticated account's role before creating or activating an account, or changing any AI model selection. Apply the model check to camera creation and update requests that include a model assignment.
- Hide Admin controls from Users in the dashboard. Enforce the same restrictions on direct API requests. Return HTTP 401 for unauthenticated requests and HTTP 403 for authenticated Users attempting an Admin-only action.
- The backend logs account creation, model selection, and denied Admin actions. Inference worker logs show whether the selected model passed validation and was loaded. Logs exclude passwords and session tokens.

## Verification criteria

Use one Admin session and one User session. Check the dashboard, the API response, persisted state, and backend logs.

| Test | Expected result |
| --- | --- |
| Admin creates a User account and activates it if required | The account has the User role and can sign in once active. |
| Admin changes the active model or a camera assignment | The selected model is saved and reflected in the dashboard. Verify actual worker inference for changes to the running model. |
| User opens the dashboard | Account administration and model selection controls are unavailable. |
| User sends account creation, activation, or model change requests directly | Each request returns HTTP 403, leaves state unchanged, and records the denied action. |
| A request without a session attempts the same actions | Each request returns HTTP 401 and leaves state unchanged. |

## Run and retest on Windows

In the root `.env`, set `PLATFORM_ADMIN_PASSWORD` to a unique password of 16–72 bytes. The first startup creates `admin` in PostgreSQL. Changing the environment value after the account exists leaves its stored password in effect. To test through HTTPS, set `PLATFORM_SECURE_COOKIE=true`.

For LAN access, set `DASHBOARD_BIND` in `.env` to the SiteGuard PC's LAN IPv4 address, then recreate the frontend with `docker compose up -d frontend`. From another LAN device, open `http://<LAN-IP>:8080/` or use the configured `DASHBOARD_PORT`. Expect the SiteGuard sign-in page. Run `docker compose port frontend 8080` to verify the bind address and `docker compose logs --tail 80 frontend backend` to inspect errors. On Windows, check the firewall's Private network rules if the site responds on the host PC but times out from another device. For the loopback test commands below, set `$env:DASHBOARD_BIND = '127.0.0.1'`.

Use a disposable Compose project for this test because the script creates test accounts and an inventory camera. Keep the ONNX file for the initially selected model in `models/`. To switch to the other model, install its supported artifact as well. SiteGuard uses `models/finalboss.onnx` for YOLO11 and `models/ppe.onnx` for YOLOX unless the startup model has a custom `MODEL_PATH`.

```powershell
python -B -m unittest discover -s platform/worker -p 'test_*.py'
$env:DASHBOARD_PORT = '8081'
$env:RTSP_PORT = '8556'
docker compose -p siteguard-role-check --profile inference config --quiet
docker compose -p siteguard-role-check --profile inference up --build -d postgres backend mediamtx frontend worker
python -B platform/backend/check_roles.py --url http://127.0.0.1:8081
docker compose -p siteguard-role-check --profile inference logs --tail 100 backend worker frontend
```

The backend image build runs the Go authorization tests. Enter the Admin password when prompted by the integration script. The script should print `Platform role checks passed.` It checks anonymous dashboard and HLS rejection, Admin account creation, User sign-in, direct API permission checks, saved camera and model state, and logout. To check that a different model selection is persisted, add `--alternate-model ppe-yolox` or `--alternate-model ppe-yolo11` for the installed alternate artifact. The script restores the original selection.

For browser and inference verification, open the test dashboard, sign in as Admin, and select the alternate model in **Model Management**. Wait for `worker model switch applied` in the worker log, and confirm observations resume from the test camera. The **Selected** badge represents the saved configuration. The worker validates the artifact before replacing its current inference process. On validation failure the existing inference process keeps running and the worker logs `worker model refresh failed`. Sign in with a User account and verify that **User Accounts** and the model selection buttons are unavailable, while live monitoring is accessible.

Search the backend logs for `operation=create_account`, `operation=assign_camera_model`, or `operation=select_model` to locate access failures. Check the frontend logs for HLS proxy errors.
