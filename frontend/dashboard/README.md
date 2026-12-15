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

## Verify Review

Use Node.js 22 or later, installed dashboard dependencies and a Chromium browser. Run these commands from the repository root in PowerShell.

```powershell
npm.cmd --prefix frontend/dashboard run build
$env:SITEGUARD_TEST_BROWSER = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
node frontend/dashboard/check-settings.mjs --review
```

Expect three fixture cards in the gallery. **Search events** and the **Status** dropdown appear in the top header. Search for an event name and select Open or Resolved to narrow the gallery. The test checks that clicking a card opens the JPEG on the left and event details on the right, that resolving updates the action to **Reopen**, and that the previous `#incidents` bookmark opens Review.

On a running dashboard, sign in with Review access, open **Review**, and select a saved event. Verify the annotated snapshot, Status and Severity in the details panel, followed by the timestamp in the configured time zone, camera, Customer, Group and event ID. Below 650 px the details sit under the snapshot. Check the browser console for `Review snapshot load failed`, the Network panel for the event image and status update, and `docker compose -p siteguard logs --tail 80 frontend backend` for server errors.

## Verify the dashboard redesign

Run the Edge fixture check above. It should also print `Camera grid, remaining dashboard pages, mobile navigation and sign-in layout verified.` The fixture checks Live grid view, CCTV selection, Customer and Group filtering, camera details editing, Review dates and Settings at a 390 px viewport. It also opens the overlay, overview, reports, models, account settings and sign-in pages.

With Docker running and the existing Platform environment configured, deploy from the repository root with `docker compose -p siteguard up --build --no-deps --wait -d frontend`. On the running dashboard, confirm Live uses the camera grid and the single-camera view opens from the CCTV picker. Check Review and Settings on desktop and mobile. Inspect the browser console for rendering failures and run `docker compose -p siteguard logs --tail 80 frontend backend` for proxy or API failures. If camera playback fails, inspect the Network panel for the HLS playlist and `docker compose -p siteguard logs --tail 80 mediamtx worker` for stream status.

In Settings, the top header contains **General** and **Camera detection**. Admins and Owners also see **Accounts**, and Owners see **Model permissions**. Run the Edge fixture check above to verify section changes, the active section marker, the legacy Accounts bookmark, and navigation at desktop and mobile widths. Inspect the browser console for navigation errors.

## Verify AI model cards

Open **AI models** to see the catalog visible to the signed-in account. Open **Settings → Camera detection** to choose a CCTV, model, tools and sample interval. Run the [camera AI verification](../../platform/CAMERA_AI.md) for role, provider, motion and overlay tests.

## Verify Help in the account menu

With Node.js installed, run `npm run build` from `frontend/dashboard`. With the Dashboard running, sign in and open the current account menu at the bottom of the sidebar. Expect **Help** immediately above **Sign out**. Click **Help** and confirm the menu closes and the **Help** page opens with its title. Inspect the build terminal for TypeScript errors or the browser console for rendering errors.

## Verify dashboard branding

Run the Edge fixture check in [Verify Review](#verify-review). It checks that the transparent blue Cyclops logo loads on Sign in and above the sidebar navigation, and supplies the SVG icon in the browser tab. On mobile, open the sidebar and select the logo to return to Live and dismiss navigation. Inspect the frontend build output for asset imports and the browser Network panel for failed SVG requests.

## Verify the Overview layout

Run `npm run build` from `frontend/dashboard` with Node.js installed. In the running Dashboard, open **Overview** with an account that has Overview and Incidents access. Verify that the compliance chart and recent PPE incidents render. Open **Live view** to check camera feeds. Inspect the browser console for render errors and `docker compose logs --tail 80 frontend` for frontend serving failures.

## Verify the dashboard header

Run `npm run build` from `frontend/dashboard` to verify the sidebar build. In the running Dashboard, sign in and check that the sidebar displays icons. Hover over an icon or focus it with Tab to see its label. Open the account icon to access Account settings, Help, and Sign out. At a narrow width, open the sidebar with the menu button and verify that selecting an icon navigates and closes the sidebar. Inspect the browser console or `docker compose logs --tail 80 frontend` for failures.

Run `npm run build` from `frontend/dashboard` with Node.js installed. Sign in and navigate between Live view, Overview and Help. On Live view, expect the visible **CCTV (n)** and **Filter** labels alongside the icon controls. Use Tab to reach the CCTV, Customer filter, reset, grid and notification controls. Their accessible names should describe their actions. The Help heading appears in the page content. Inspect the build terminal and browser console for failures.

## Verify Live view header controls

Run the [Edge fixture check](#verify-review) with Node.js 22 or later, installed dashboard dependencies and Chromium. It checks the customer count, name search, empty results, Escape dismissal and keyboard selection.

On the running dashboard, sign in with Live view access. The **CCTV (n)** label sits inside the field at rest and moves to the top border when focused. Type part of a camera name. The results narrow as you type and the label continues to show the total for the current Customer filter. Each result shows the camera name and status. When more than five cameras match, scroll to later results. Use the chevron to hide and show the results while keeping the search text. Click a row or press Enter after highlighting it with an arrow key to view the camera. Escape and moving focus away close the results. Check the field at desktop and mobile widths. Inspect the build terminal and browser console for rendering errors. For missing camera data, inspect the browser Network tab and run `docker compose -p siteguard logs --tail 80 frontend backend` from the repository root.

In the camera grid, double-click a tile to open it in One View. Keyboard users can focus the tile and press Enter. Use the **Camera grid** button to return to the grid. The Edge fixture check verifies that a single click leaves the grid in place and that a double-click selects the camera inline.

The top-right dot on each CCTV tile is green for Online, red for Offline and amber for Maintenance. Hover over the dot for the status text. The caption contains the CCTV name on one line. The Edge check verifies the dot colors and placement and the single-line caption.

## Verify notifications

Run the [Edge fixture check](#verify-review) to check update notifications. Save a camera edit or use **Resolve** inside a Review modal. Expect the result in the bottom-right corner of the viewport. The fixture checks a successful update and a failed update with the modal open, the mobile position, and dismissal. On the running dashboard, inspect the browser Network panel for the response from a failed update and use `docker compose -p siteguard logs --tail 80 frontend backend` to inspect server errors.

Run `npm run build` from `frontend/dashboard` with Node.js installed. On the running Dashboard, enable PPE incident and camera offline alerts and sign in with access to the relevant feeds. Open the bell at desktop and mobile widths. Expect a right-side drawer covering the window height, with a fixed header and a scrollable list when notifications overfill it. Check that PPE entries show the incident date and time. For an offline camera, expect its last observation time in the site timezone or `Last seen unavailable` when the camera has never reported. Click inside the panel to verify it stays open, then click the backdrop, press Escape, or use the close button to dismiss it. Inspect the browser console for rendering errors, the dashboard API response for `occurredAt` or `lastSeenAt`, and `docker compose logs --tail 80 frontend backend` for API failures.

## Verify the sign-in page

Run the Edge fixture check in [Verify Review](#verify-review) and confirm **AGB Smart Monitoring** sits below the logo and **Powered by AGB Communicaton Co., Ltd.** sits in the lower-right corner of the sign-in card. The fixture verifies the layout on desktop and mobile. Inspect the browser console for rendering failures and `docker compose -p siteguard logs --tail 80 frontend backend` for serving errors.

Run `npm run build` from `frontend/dashboard` with Node.js installed. Open the running Dashboard in a private browser window. Expect the AGB brand and sign-in form side by side on desktop and stacked on mobile. Check the password visibility button, submit invalid credentials to see an inline error, then sign in with a valid test account. Inspect the browser console for layout or rendering errors, the Network tab for `POST /api/v1/login`, and `docker compose logs --tail 80 frontend backend` from the repository root for server-side failures.

## Demo photo sources

- [North Gate preview — Rabot Dutilleul](https://www.rabotdutilleul.com/entreprise-generale/)
- [Tower A preview — Unidevelopment](https://www.kusocinskiego.pl/budynek-a)
- [Loading Bay preview — Webridge Properties](https://www.webridge.ae/en/diva/construction-updates/january-2)
## Verify the Cameras header

Run `npm run build` from `frontend/dashboard` with Node.js installed. Sign in with Cameras access and open **Cameras**. Verify the header shows **Search cameras** and **Add camera**. Search by camera name, Unit ID and Customer, then clear the query to restore the list. Use **Add camera** to open the existing form and save a camera in a test account. Inspect the build terminal or browser console for errors, and `docker compose logs --tail 80 frontend backend` for API failures.

## Customer, Group and CCTV name

**Customer** is the company or organization using the plan. **Group** is an optional location within that Customer, such as Main Gate or Main Hall. **CCTV name** is the camera's display name, such as CAM-01 or CCTV-000001. Enter or reuse Customer and Group names when adding or editing a camera. Existing camera records retain their Customer value and initially have an empty Group. Editing the display name leaves the camera's internal ID and stream path intact.

**Unit ID** is the ID configured for approved Unit ID ingress. Find it in the **Cameras** table and the read-only field in **Edit camera**. The inventory shows **Unassigned** when Unit ID ingress is absent, including direct streams and inventory-only entries. The inventory search matches the displayed Unit ID.

To verify Unit ID display, run the Edge fixture check in [Verify Review](#verify-review) and the disposable integration check in the [camera AI guide](../../platform/CAMERA_AI.md). Expect a `CAM-01` display name paired with Unit ID `CCTV-000001` in the Cameras browser fixture. The same check verifies that Unit ID is absent from Live View and Review. The API check verifies that an approved Unit ID is returned after a camera rename, while a direct stream returns a null Unit ID. If a configured Unit ID is missing, inspect the dashboard API response in the Network panel and run `docker compose -p siteguard logs --tail 80 backend frontend`. Check the configured approved path and ID using the [Unit ID ingress guide](../../platform/streaming/README.md).

Run the [Edge fixture check](#verify-review), then run the Docker and Python checks in the [camera AI guide](../../platform/CAMERA_AI.md). The disposable API check exercises camera details creation, updates, legacy data, and rejection of edits across account scopes. On Live, select a Customer before selecting a Group. Cameras from a different Customer remain outside the result even if their Group has the same name. Check that changing Customer clears the Group selection and Reset restores the full camera list. Inspect the Network panel for camera requests and run `docker compose -p siteguard logs --tail 80 frontend backend` for proxy or backend failures. Backend validation messages use `camera inventory operation=create` or `camera inventory operation=edit`.
