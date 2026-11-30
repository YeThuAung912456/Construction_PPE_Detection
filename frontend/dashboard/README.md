# SiteGuard safety dashboard

See the [React dashboard code notes](../../docs/code-notes/README.md#react-dashboard) for file descriptions and verification steps.

Start the Go, PostgreSQL, and MediaMTX stack from the repository root with `docker compose up --build -d`. Open `http://127.0.0.1:8080/` to use the deployed dashboard. For frontend development, run these commands from `frontend/dashboard`.

```sh
npm ci
npm run dev
npm run build
```

Vite writes the production build to `dist/`. All dashboard data and edits go through Go and PostgreSQL. Vite development and preview proxy both `/api/v1` and `/live` to the running Compose frontend on port 8080. Set `SITEGUARD_DEV_ORIGIN` in `.env.local` if that frontend uses a different origin. Notification preferences control the in-app panel. External delivery requires a configured notification service.

## Go platform integration

`openapi.mock.json` describes the Go service's `/api/v1` contract. `src/generated.d.ts` contains generated bindings, and `src/api.ts` uses them to call Go. The deployed Nginx frontend proxies API and HLS traffic to Go and MediaMTX. [Platform setup](../../platform/README.md)

```sh
npm run generate:api -- openapi.mock.json -o src/generated.d.ts
```

MediaMTX serves HLS playlists through `/live/`. The browser uses native HLS playback where available and loads hls.js for other supported browsers.

## Demo photo sources

- [North Gate preview — Rabot Dutilleul](https://www.rabotdutilleul.com/entreprise-generale/)
- [Tower A preview — Unidevelopment](https://www.kusocinskiego.pl/budynek-a)
- [Loading Bay preview — Webridge Properties](https://www.webridge.ae/en/diva/construction-updates/january-2)
