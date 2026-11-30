# Enterprise dashboard

Next.js serves the administrator sign-in and camera registry. The browser uses the same-origin `/api/v1` proxy. It holds the session token in memory and revokes it through the API on sign-out. Refreshing the page requires signing in again.

Use the [Enterprise setup](../README.md) to start the dashboard with its FastAPI and PostgreSQL services.
