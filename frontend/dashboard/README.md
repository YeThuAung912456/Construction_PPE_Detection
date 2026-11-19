# SiteGuard safety dashboard

Run these commands from `frontend/dashboard`.

```sh
npm ci
npm run dev
npm run build
```

Vite writes the static production build to `dist/`. The seven routes use URL hashes, so they work on static hosts without route rewrites. Demo data is enabled by default. Camera snapshots are illustrative photos, and changes to cameras, incidents, and preferences are stored in this browser. Clearing this site's local storage resets the demo. Notification preferences control the demo notification panel. Delivery requires an external service.

## FastAPI integration

`openapi.mock.json` describes the proposed frontend contract. `src/generated.d.ts` contains generated OpenAPI bindings, and `src/api.ts` is the typed HTTP client and mock adapter. The existing project API uses unversioned routes, so a future FastAPI service must match this contract or the adapter must map its actual routes and schemas.

```sh
npm run generate:api -- openapi.mock.json -o src/generated.d.ts
npm run generate:api -- https://your-api.example/openapi.json -o src/generated.d.ts
```

If the OpenAPI path keys already include `/api/v1`, use the API origin in the base URL to avoid a duplicate prefix and update the adapter's path keys. Set `VITE_DATA_MODE=api` and `VITE_API_BASE_URL=/api/v1` in `.env.local` for a same-origin deployment. Vite environment variables are public browser configuration. Keep credentials server-side and use the deployment's session strategy. For a separate API origin, configure FastAPI CORS and agree on session handling before enabling authenticated calls.

Use an HTTP(S) stream playable by a browser for `streamUrl`. Raw RTSP sources belong behind the external video gateway. The browser talks to FastAPI. The backend, video worker, inference service, and PostgreSQL remain external to the frontend.

## Demo photo sources

- [North Gate preview — Rabot Dutilleul](https://www.rabotdutilleul.com/entreprise-generale/)
- [Tower A preview — Unidevelopment](https://www.kusocinskiego.pl/budynek-a)
- [Loading Bay preview — Webridge Properties](https://www.webridge.ae/en/diva/construction-updates/january-2)
