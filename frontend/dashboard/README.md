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

## Verify AI model cards

Open **AI models** to see the catalog visible to the signed-in account. Open **Settings → Camera detection** to choose a CCTV, model, tools and sample interval. Run the [camera AI verification](../../platform/CAMERA_AI.md) for role, provider, motion and overlay tests.

## Verify Help in the account menu

With Node.js installed, run `npm run build` from `frontend/dashboard`. With the Dashboard running, sign in and open the current account menu at the bottom of the sidebar. Expect **Help** immediately above **Sign out**. Click **Help** and confirm the menu closes and the **Help** page opens with its title. Inspect the build terminal for TypeScript errors or the browser console for rendering errors.

## Verify dashboard branding

Run `npm run build` from `frontend/dashboard` with Node.js installed, or run `docker compose -p siteguard build frontend` from the repository root with Docker running. Check the **AGB Smart Monitoring** logo on the sign-in page and the title and icon in the browser tab. After signing in on desktop, the first navigation icon should be at the top of the sidebar with no logo or empty brand row above it. On mobile, open the sidebar and use its close button. Inspect the frontend build output for import errors and the browser console for rendering errors.

## Verify the Overview layout

Run `npm run build` from `frontend/dashboard` with Node.js installed. In the running Dashboard, open **Overview** with an account that has Overview and Incidents access. Verify that the compliance chart and recent PPE incidents render. Open **Live view** to check camera feeds. Inspect the browser console for render errors and `docker compose logs --tail 80 frontend` for frontend serving failures.

## Verify the dashboard header

Run `npm run build` from `frontend/dashboard` to verify the sidebar build. In the running Dashboard, sign in and check that the sidebar displays icons. Hover over an icon or focus it with Tab to see its label. Open the account icon to access Account settings, Help, and Sign out. At a narrow width, open the sidebar with the menu button and verify that selecting an icon navigates and closes the sidebar. Inspect the browser console or `docker compose logs --tail 80 frontend` for failures.

Run `npm run build` from `frontend/dashboard` with Node.js installed. Sign in and navigate between Live view, Overview and Help. On Live view, expect the visible **CCTV (n)** and **Filter** labels alongside the icon controls. Use Tab to reach the CCTV, Customer filter, reset, grid and notification controls. Their accessible names should describe their actions. The Help heading appears in the page content. Inspect the build terminal and browser console for failures.

## Verify Live view header controls

Run `npm run build` from `frontend/dashboard` with Node.js installed. On the running Dashboard, sign in with Live view access and open **Live view** with at least six cameras across two customers. Open **CCTV (n)** and verify that about five camera rows fit at a time and that scrolling reveals the rest. Each row should display the camera name. Customer names appear in the separate Filter menu. Select a camera to close the dropdown and show its feed. Open **Filter** and select a Customer from the menu directly below the button. The counter, dropdown and grid should update immediately. Choose **Reset** to restore all customers. Check Escape dismissal and layout at desktop and mobile widths. Inspect the build terminal or browser console for errors. If camera data fails to load, inspect the browser Network tab and run `docker compose logs --tail 80 frontend backend` from the repository root.

## Verify notifications

Run `npm run build` from `frontend/dashboard` with Node.js installed. On the running Dashboard, enable PPE incident and camera offline alerts and sign in with access to the relevant feeds. Open the bell at desktop and mobile widths. Expect a right-side drawer covering the window height, with a fixed header and a scrollable list when notifications overfill it. Check that PPE entries show the incident date and time. For an offline camera, expect its last observation time in the site timezone or `Last seen unavailable` when the camera has never reported. Click inside the panel to verify it stays open, then click the backdrop, press Escape, or use the close button to dismiss it. Inspect the browser console for rendering errors, the dashboard API response for `occurredAt` or `lastSeenAt`, and `docker compose logs --tail 80 frontend backend` for API failures.

## Verify the sign-in page

Run `npm run build` from `frontend/dashboard` with Node.js installed. Open the running Dashboard in a private browser window. Expect the AGB brand and sign-in form side by side on desktop and stacked on mobile. Check the password visibility button, submit invalid credentials to see an inline error, then sign in with a valid test account. Inspect the browser console for layout or rendering errors, the Network tab for `POST /api/v1/login`, and `docker compose logs --tail 80 frontend backend` from the repository root for server-side failures.

## Demo photo sources

- [North Gate preview — Rabot Dutilleul](https://www.rabotdutilleul.com/entreprise-generale/)
- [Tower A preview — Unidevelopment](https://www.kusocinskiego.pl/budynek-a)
- [Loading Bay preview — Webridge Properties](https://www.webridge.ae/en/diva/construction-updates/january-2)
## Verify the Cameras header

Run `npm run build` from `frontend/dashboard` with Node.js installed. Sign in with Cameras access and open **Cameras**. Verify the header shows **Search cameras** and **Add camera**. Search by camera name, Unit ID and Customer, then clear the query to restore the list. Use **Add camera** to open the existing form and save a camera in a test account. Inspect the build terminal or browser console for errors, and `docker compose logs --tail 80 frontend backend` for API failures.
