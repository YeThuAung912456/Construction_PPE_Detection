# Platform roles and permissions

| Operation | Owner | Admin | User |
| --- | --- | --- | --- |
| Create accounts in Settings | Admin and User | User | No |
| Use operational pages and General settings | Yes | Yes | Yes |
| Grant or revoke model access | Any Admin or User | No | No |
| Assign a registered CCTV to an account | Yes | No | No |
| Configure camera detection | All cameras and installed models | Visible cameras and granted models | Visible cameras and granted models |
| Change personal credentials | Yes | Yes | Yes |

Admins see their cameras and the cameras of Users they created. Users see cameras they created or received from the Owner. Incident images, live media and detection overlays use the same camera scope. New managed accounts start without model grants. A camera has one shared detection configuration. The worker checks the configuring account's camera scope and model grant on refresh. The legacy active-model endpoint sets the default for future bootstrap cameras and requires Owner access.

Open **Settings → Accounts** to create accounts. Open **Settings → Model permissions** as Owner to grant models. The personal sidebar menu contains Account settings, Help and Sign out. See the [camera AI guide](CAMERA_AI.md) for setup, supported formats and repeatable end-to-end checks.

### Verify User access

Run the Edge fixture check in the [dashboard README](../frontend/dashboard/README.md) and the disposable Compose and Python checks in the [camera AI guide](CAMERA_AI.md). A User with an empty legacy feature list can open operational pages, edit settings and manage cameras in their scope. Direct requests to create accounts return HTTP 403. Camera detection rejects a model without an Owner grant and accepts a granted model with compatible tools. Inspect the browser Network panel and run `docker compose -p siteguard logs --tail 80 frontend backend` for API failures. Look for `operation=create_account` or `operation=configureDetection` in access failures.

### Promote an existing sole Platform account

Deploy the updated Platform backend and frontend first. Verify the existing `admin` login, then run the following from PowerShell on the Platform host. This operation requires access to the Platform PostgreSQL container. It stops if any other account exists. The existing password remains in use and the account's previous browser sessions are revoked.

```powershell
$promotion = @'
BEGIN;
LOCK TABLE platform_accounts IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT count(*) FROM platform_accounts) <> 1
     OR NOT EXISTS (SELECT 1 FROM platform_accounts WHERE username = 'admin' AND role = 'Admin') THEN
    RAISE EXCEPTION 'Expected exactly one Platform account named admin with role Admin';
  END IF;
END $$;
UPDATE platform_accounts SET role = 'Owner' WHERE username = 'admin';
DELETE FROM platform_sessions WHERE username = 'admin';
COMMIT;
SELECT username, role FROM platform_accounts;
'@
$promotion | docker exec -i siteguard-postgres-1 psql -U siteguard -d siteguard -v ON_ERROR_STOP=1
```

Expect one row, `admin | Owner`. Sign in again and open **Settings → Accounts**. Verify that the current session reports the Owner role and that the account list contains exactly one Owner. Use `docker logs --tail 80 siteguard-backend-1` for schema and sign-in errors, and check the `psql` output for the account promotion.
