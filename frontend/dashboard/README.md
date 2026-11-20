# SiteGuard safety dashboard

See the [React dashboard code notes](../../docs/code-notes/README.md#react-dashboard) for file descriptions and verification steps.

Run these commands from `frontend/dashboard`.

```sh
npm ci
npm run dev
npm run build
```

Vite writes the static production build to `dist/`. The seven routes use URL hashes, so they work on static hosts without route rewrites. Demo data is enabled by default. Camera snapshots are illustrative photos, and changes to cameras, incidents, and preferences are stored in this browser. Clearing this site's local storage resets the demo. Notification preferences control the demo notification panel. Delivery requires an external service.

## Go platform integration

`openapi.mock.json` describes the Go service's `/api/v1` contract. `src/generated.d.ts` contains generated OpenAPI bindings. `src/api.ts` provides the typed HTTP client and demo adapter. The [platform setup](../../platform/README.md) builds the frontend in API mode and proxies browser traffic to Go and MediaMTX.

```sh
npm run generate:api -- openapi.mock.json -o src/generated.d.ts
```

Set `VITE_DATA_MODE=api` and `VITE_API_BASE_URL=/api/v1` in `.env.local` for a custom same-origin deployment. Vite environment variables are public browser configuration. Keep credentials server-side.

MediaMTX serves HLS playlists through `/live/`. The browser uses native HLS playback where available and loads hls.js for other supported browsers.

## Demo photo sources

- [North Gate preview — Rabot Dutilleul](https://www.rabotdutilleul.com/entreprise-generale/)
- [Tower A preview — Unidevelopment](https://www.kusocinskiego.pl/budynek-a)
- [Loading Bay preview — Webridge Properties](https://www.webridge.ae/en/diva/construction-updates/january-2)
