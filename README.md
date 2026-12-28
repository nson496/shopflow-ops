# ShopFlow Ops

ShopFlow Ops is a local workspace for coordinating AdsPower profiles, reviewing order and product data, tracking work, and exporting files. It does not use TikTok Shop Open API or Etsy API to read or write marketplace data. A default-off RPA path attaches to the already-open Seller Center tab in one configured AdsPower Profile, reads Orders, merges masked order data into ShopFlow, and can append mapped rows to Google Sheets only when its separate write flag is enabled.

## Run locally

Requires Node.js 20.6 or later (the start command uses Node's built-in `.env` loader). From this folder:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm start
```

Open <http://127.0.0.1:4174>. The default bind address is localhost. Set `HOST` and `PORT` in `.env` if needed. Do not put secrets in `public/`, browser code, logs, or source control.

## Windows desktop window

From version 0.2.4, RPA stays enabled on fresh installs and upgrades, including older configurations with disabled feature flags. Configure the selected shop/profile, authorization and Google connections before running. Jobs and schedules are started separately. This release policy is recorded in RELEASE_REQUIREMENTS.md.

Version 0.2.3 adds **Cài đặt → Thiết lập Google, Sheet và RPA**. Enter the Google OAuth Client ID and Secret, save the Sheet and Drive folder links, then choose a mapped AdsPower profile and enable RPA. The app generates its encryption key automatically for a fresh setup, preserves existing keys, and applies saved changes by restarting its local backend inside the same Windows window. Sign in using **Kết nối Google**, grant the selected Label folder, check the connection, and read Sheet headers before running orders. A separate Ideas spreadsheet is optional. Saved secrets are kept locally in `data/app-config.json`, are never returned to the settings form, and are excluded from Git and release packages. The form stores an operator confirmation of the configured TikTok authorization; it does not independently verify the platform grant.

Download the one-file installer from the [latest public GitHub Release](https://github.com/nson496/shopflow-ops/releases/latest). It installs the bundled Node runtime and app under `%LOCALAPPDATA%\ShopFlowOps`, starts the local server, and opens ShopFlow.exe in its own Windows window using embedded Microsoft WebView2. A fresh install starts with an empty workspace and the default configuration keys in a local `.env`; credentials and shop data are never bundled. Reinstalling in the same folder keeps the existing `.env`, `data/`, and `exports/`. The Desktop shortcut targets ShopFlow.exe directly. Closing the window keeps jobs running in the system tray; select Thoát ShopFlow to stop. Setup errors include the failed step and are saved to logs/setup.log; runtime errors are saved to logs/desktop.log. Windows x64 with .NET Framework 4.6.2 or later is required. If WebView2 Runtime is missing, the included signed Microsoft bootstrapper installs it with an Internet connection.

## Public GitHub updates

The public source repository is `https://github.com/nson496/shopflow-ops`. From **Cài đặt → Cập nhật ShopFlow**, the app reads the public `package.json` on branch `main` over HTTPS. Checking and downloading updates do not require a GitHub sign-in.

To publish a newer app build, increase the semantic version in both `package.json` and the root entry in `package-lock.json`, then commit and push the change to `main`. The in-app updater compares those versions. A new commit with the same version is intentionally not treated as a newer app build.

When the employee chooses **Cập nhật ngay**, ShopFlow downloads the public GitHub source archive, checks its app name, version, and dependency requirements, then updates the app source and restarts the local server. It keeps `.env`, `data/`, `exports/`, and `node_modules/` on the computer. If a build changes dependencies or the Node requirement, the updater stops and asks for a manual app update; it does not install packages.

The public repository must not contain `.env`, local `data/`, `exports/`, Google IDs, real shop/order data, or credentials. `.env.example` uses blank Google resource IDs; set actual values only in the local `.env` or app settings.

`HOST` is restricted to `127.0.0.1`, `localhost`, or `::1`. The app has no login or role-based access control; do not share it over a LAN.

The server uses Node.js built-in modules; `puppeteer-core` is declared for the optional AdsPower CDP connector. Existing `node_modules`, `.env`, shop/profile mappings, Sheet settings, and non-demo workspace records are kept. The default `APP_MODE=live` removes only identified fixture rows and simulator history; a fresh workspace starts without sample shops or orders. Simulator pages and endpoints return 404 in this mode. Set `APP_MODE=demo` explicitly only in an isolated test workspace to run fixtures. This setup mode does not mean all live marketplace actions are implemented or enabled.

For import/export practice with synthetic data and no changes to this workspace's `data/`, make a fresh sandbox copy and run it on another port:

```powershell
$sourceRoot = 'E:\Projects\QuanLyTikTokShop'
$demoRoot = Join-Path $env:TEMP ('ShopFlowOps-Demo-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $demoRoot | Out-Null
robocopy $sourceRoot $demoRoot /E /XD .git data exports node_modules /XF .env
if ($LASTEXITCODE -ge 8) { throw 'Could not copy the ShopFlow demo workspace.' }
Push-Location $demoRoot
$env:PORT = '4174'
node server.mjs
# Press Ctrl+C to stop, then run Pop-Location.
```

The sandbox starts with seed demo records because `data/` and `.env` were not copied. Use synthetic order values, inspect the import preview, confirm the import only inside the sandbox, and export the resulting XLSX there.

## Current operating mode

- **Hỗ trợ thủ công** is the default. It never calls AdsPower Local API. Add a profile ID and display name, link it explicitly to a Shop, Marketplace, and Region, then open the profile yourself in the AdsPower desktop app.
- **AdsPower Local API** is an optional profile-only mode. After selecting and saving this mode, an explicit **Refresh** reads profiles. Starting a queued job may open its selected profile; completion or Stop closes only a profile that this job opened, after saving the job state. A profile that was already open is left open.
- ShopFlow's Orders UI reader can attach to an already-open AdsPower profile only when the local test gate, exact host allowlist, and profile/shop mapping are valid. It verifies the visible shop and reads mapped order/detail fields; it never starts or closes an already-open profile.
- Jobs are processed sequentially. A profile cannot have two active jobs. Stop waits for an in-flight profile-open request to reach a safe point, retains confirmed records, and does not close other profiles.
- **Dừng cả lượt chạy** stops every queued job in that `runId`, asks an opening job to stop at a safe point, and stops a job waiting for staff. **Dừng profile này** stops only that profile's job. The app closes only profiles opened by that job, after saving its result; it never closes a profile that was already open or belongs to another run.
- Seller Center access is limited to the gated Orders UI read/sync path described below. That path may update masked order and line-item data in ShopFlow after a complete read. Google Sheet writing has an independent default-off flag. Inbox reads/sends, listing changes, automatic Label download from Seller Center, Label creation/purchase, shipping confirmation, and Etsy live reads are not implemented as live workflows.
- AdsPower Local API status is checked only when a profile diagnostic is requested. A successful API response or an open profile does not mean that CDP, a Seller Center tab, or the mapped shop has been verified.

## Seller Center local simulator

Open <http://127.0.0.1:4174/seller-center-demo> to inspect the fake Seller Center. Its data is isolated in `data/seller-center-demo.json`; the existing `data/state.json` remains the ShopFlow workspace database. The simulator contains masked sample orders, an explicit two-order package suggestion, sample Inbox conversations, and listings/Labels produced by ShopFlow demo actions.

The **Automation Center** starts Orders and Inbox preview workflows for one explicitly selected, correctly mapped shop/Profile. Jobs share the sequential local-simulator queue; the panel shows the current profile, shop, step, progress, and errors. Pause, resume, stop-profile, and stop-all act on the workflow runner. A run closes only the simulator profile it opened. Stop-all waits for safe completion and profile close before showing a terminal status.

To try Orders or Inbox, open **Automation Center**, select the shop and its mapped Profile, set a filter and item limit, then start the simulator read. Review the masked preview before choosing **Xác nhận lưu preview vào ShopFlow**; that confirmation changes local workspace data only. The legacy direct sync endpoints are locked to prevent saving before preview. Confirming a package, creating a demo Label, sending a demo reply, and publishing a demo listing remain separate employee-confirmed simulator actions in the existing screens. All these actions remain local to the simulator.

For a no-write order-to-Sheet rehearsal, use **Dry-run đồng bộ → Sheet**. It pages through the local Seller Center simulator, merges orders into temporary copies, builds line-item rows using the configured Sheet headers, and shows append/duplicate/review counts. It does not update `data/state.json`, the simulator file, Google Sheets/Drive, TikTok, or AdsPower. The Sheet adapter used by this path is mock-only; any attempt to append is rejected. A suggested shared-package tracking number is shown separately and is not placed in the Tracking cell until the package is confirmed in the simulator. Missing line-item IDs and duplicate keys stay out of the append count. Hidden headers are excluded, `Xưởng`, `Tình trạng`, `Phí xưởng`, `Phí FF`, `Shipping`, and `Scan` stay blank, and `Shape`/`Dimension` stay blank. The selected Profile is checked only against the saved mapping; no Profile is opened or closed.

- **Order sync** pages through the simulator order list and reads line items. ShopFlow deduplicates by `shop ID + Order ID + line-item ID`; a missing line ID is flagged for review. Package suggestions show their exact Order IDs and require employee confirmation. Confirmed orders remain separate rows with the same package and tracking number.
- **Labels** can be generated as local demo PDFs for an order or confirmed package. The filename contains the Order IDs. This is not a purchased shipping label and does not confirm shipment. For an existing label exported manually from Seller Center, select the exact Shop and Order ID in Profile & queue, attach the PDF/PNG/JPEG, and after the user clicks “Gắn & tải lên Drive,” ShopFlow checks the configured Drive folder and uploads without a second confirmation prompt. The filename and Drive idempotency key use Shop + Order ID, so re-exporting the same order does not create a second upload. Drive requires configured OAuth and folder write access. Automatic download from Seller Center remains unavailable until its label row/action and download response are verified on the live UI; ShopFlow does not infer selectors or click create/buy/ship controls.
- **Inbox sync** copies masked simulator conversations into ShopFlow. A reply runs only after an employee submits it; ShopFlow records success only after the simulator confirms. A request ID prevents duplicate simulator sends. Existing workspace sample conversations remain drafts.
- **Listing preparation** saves a per-shop draft. The employee can separately confirm a local demo publish after product approval and rights confirmation; the simulator returns a demo listing ID and URL. It does not create a TikTok listing.
- The browser-control boundary is in `integrations/browser-control.mjs`. The local adapter talks only to the simulator service. The live adapter is disabled and rejects Seller Center actions.
- Reply, package confirmation, Label creation, and listing actions have durable local intents and are reconciled against simulator state after restart. An uncertain reply/listing stays in review; the app does not blindly repeat it. The demo Seller Center is not a live platform.

Run the built-in checks with `node --test` or `npm.cmd test` in PowerShell. The tests cover pagination, deduplication, ambiguous line IDs, package confirmation, demo replies, listing confirmation, Label PDF output, shop mismatch, profile preservation, and workflow controls. They use in-memory simulator data and do not read or write `data/state.json`.

## Automation Center

Open **Automation Center** in the app to review the separate Orders, Shipping/Label, Inbox, Listing, and other Seller Center workflow cards. Each card shows its workflow state, last run, progress/count, and review status. Orders and Inbox can run in the local Seller Center simulator with a selected mapped Shop/Profile, a status filter, and an item limit. The center shows Order/line-item or masked conversation metadata in a preview first; nothing is merged into ShopFlow until the employee confirms the selected shop and row count. The local confirmation has a stable idempotency key and can be replayed safely after interruption. The selected real Profile is used only to validate the saved mapping; the simulator creates its own local profile session and never opens AdsPower.

The Center links to the existing AdsPower Refresh screen, the Orders CDP/Seller Center read-only diagnostic, and the Settings Google Sheets/Drive read-only check. Opening these screens is not a successful connection by itself; each check reports its own result. The capability table lists declared scope separately from implemented and verified status.

After choosing a mapped Shop and Profile, **Đọc hostname Profile đã mở** calls `POST /api/adspower/browser/hostnames`. This read-only check asks AdsPower whether that exact Profile is already open, obtains only its local CDP endpoint, attaches to its existing browser, reads HTTPS hostnames from open tab address bars, and disconnects CDP. It never starts or closes the Profile, navigates a page, reads page content, or saves endpoint/URL data. The response separates Local API reachability, Profile-open state, endpoint presence, browser connection, and observed hostnames. A hostname alone does not verify a Seller Center tab or the logged-in Shop. Compare the visible tab and Shop manually, then set `SELLER_CENTER_ALLOWED_HOSTS` to the exact observed Seller Center hostname; no wildcard or automatic allowlisting is used. This check does not turn on the gated Seller Center preview or any live action.

Shipping/Label and listing cards open the existing ShopFlow screens. Package grouping, demo Label creation, message replies, and listing publication remain explicit employee-confirmed simulator actions. Manual order-file import remains available in Profile & queue. The center does not enable real Label purchase, shipping confirmation, sending messages, listing publication, order changes, or Google Sheet/Drive writes.

The workflow states are **Chưa cấu hình**, **Sẵn sàng**, **Đang chạy**, **Chờ nhân viên**, **Hoàn tất**, **Lỗi**, and **Cần đối chiếu**. Simulator runs are FIFO; live Seller Center workflows are blocked. The final card for other Seller Center menus stays “Chưa cấu hình” because the account menu and permissions have not been reviewed under an approved live scope. The app does not infer menus or permissions.

## AdsPower setup

1. Install and open AdsPower on the same computer as ShopFlow. Sign in and resolve any login or security prompts in AdsPower yourself.
2. To use profile listing/open/close, enable Local API in AdsPower under **Automation → API** and confirm that the account has permission to use it. Follow the [official AdsPower Local API overview](https://localapi-doc-en.adspower.com/docs/Rdw7Iu) for the installed AdsPower version.
3. The default base URL is `http://local.adspower.net:50325`. Set `ADSPOWER_LOCAL_API_BASE` in `.env`, or edit the base URL in **Profile & hàng đợi** to match the Local API host/port configured on this computer.
4. Select **AdsPower Local API**, save the mode, then click **Refresh**. The app calls documented profile list and active-profile status endpoints. It only opens a selected profile for its job and closes only a profile it opened itself.
5. If Refresh fails, check that AdsPower is open, Local API is enabled, the account has Local API permission, and the configured host/port match the installed version. If the list is empty, the app shows **“Không có profile trong AdsPower”** and disables Start.
6. To avoid all AdsPower API calls, keep **Hỗ trợ thủ công** selected. Refresh in this mode uses only profiles entered in ShopFlow and does not call AdsPower. Open and close profiles directly in the AdsPower desktop app.

The server currently uses AdsPower's documented v1 profile-list, active-profile, start, and stop endpoints. The official docs describe the [`active` endpoint](https://localapi-doc-en.adspower.com/docs/YjFggL), [`start` endpoint](https://localapi-doc-en.adspower.com/docs/FFMFMf), and [browser connection examples](https://localapi-doc-en.adspower.com/docs/K4IsTq). Profile passwords, cookies, tokens, proxy, and fingerprint data are not stored or logged. API responses are parsed while omitting unrelated fields before they enter app state. Shop mapping is always an explicit `profile ID → Shop → Marketplace → Region` choice; profile names are not used to infer a Shop.

## Seller Center order sync through AdsPower RPA

The AdsPower RPA flow is separate from TikTok Shop Open API. It attaches to an already-open mapped Profile and uses the browser UI. The gated **Quét & cập nhật đơn · ShopFlow / Sheet** action reads the Orders list and each recognized order detail, merges masked order and line-item data into ShopFlow, and reports the new-order count with the Shop and Profile name. It does not write buyer contact data or SKU into the app. Re-running the same scan uses the Shop/order/line-item identity to update existing rows instead of adding duplicates. The older `POST /api/orders/sync` endpoint remains locked with HTTP 423.

The Idea page can open Etsy's search page in a new browser tab from the manually entered keyword or listing URL. ShopFlow does not read that page, scrape listings/metrics, or copy its content automatically. Product facts, title, tags, and images must be entered by the operator and used only when the shop has rights to them. This user-opened search link is not an Etsy automation permission.

The preview gate is explicit and defaults off in `.env.example`:

```dotenv
SELLER_CENTER_PREVIEW_ENABLED=true
SELLER_CENTER_TIKTOK_WRITTEN_APPROVAL_CONFIRMED=false
SELLER_CENTER_TIKTOK_APPROVAL_REFERENCE=
SELLER_CENTER_TIKTOK_APPROVED_SCOPES=
SELLER_CENTER_TIKTOK_APPROVED_TARGETS_JSON=[]
SELLER_CENTER_ALLOWED_HOSTS=
```

The gate stays off until the granted scope is recorded. The backend `.env` needs `SELLER_CENTER_PREVIEW_ENABLED=true`, `SELLER_CENTER_TIKTOK_WRITTEN_APPROVAL_CONFIRMED=true`, a traceable document/ticket reference in `SELLER_CENTER_TIKTOK_APPROVAL_REFERENCE`, the exact scope `orders_read_preview_safe_info_dismissal` in `SELLER_CENTER_TIKTOK_APPROVED_SCOPES`, approved hostnames in `SELLER_CENTER_ALLOWED_HOSTS`, and a matching target in `SELLER_CENTER_TIKTOK_APPROVED_TARGETS_JSON`. A target may be exact, such as `{"shopId":"shop-us","profileId":"profile-123","market":"US","scopes":["orders_read_preview_safe_info_dismissal"]}`. If the TikTok document explicitly covers all mapped shops/Profiles, use `{"allMappedProfiles":true,"scopes":["orders_read_preview_safe_info_dismissal"]}`. Both forms still require the employee to select a Profile and the server to verify its stored shop/market mapping and actual Seller Center shop on the page. These fields are an operator attestation and are not independently validated by ShopFlow. The legacy `SELLER_CENTER_AUTHORIZATION_CONFIRMED` variable is ignored. Install the declared CDP dependency (`npm install`) and restart ShopFlow after a permitted config change.

In ShopFlow, select AdsPower Local API, refresh profiles, and verify the explicit profile → shop → TikTok Shop → market mapping. Open that profile yourself in AdsPower and navigate to its Seller Center orders page. In Orders, choose **Preview Seller Center · AdsPower**, select exactly one profile/shop mapping, check the confirmation box, and run **Chẩn đoán kết nối**. Diagnostics report AdsPower API reachability, whether that profile is open, whether AdsPower returned a local CDP endpoint, whether ShopFlow attached to CDP, whether exactly one allowlisted Seller Center tab was found, and whether the expected shop name was found in the page UI. An open profile alone is not reported as a browser connection. The CDP endpoint is never returned to the browser UI or persisted.

After a successful shop check, **Đọc trang Orders · tối đa 12 dòng** reads at most 12 rows from the currently visible table and does not merge data. **Quét tất cả đơn · preview Sheet** traverses recognized pagination and order details to build a preview only. **Quét & cập nhật đơn · ShopFlow / Sheet** uses that same full read, then merges orders into local ShopFlow state and reports which Shop/Profile produced new orders. A failed or incomplete read does not merge partial results. The preview actions do not write Google Sheets, Drive, or Seller Center.

The separate **Mở đơn & preview** step is read-only. Keep the mapped Seller Center tab on its Orders list and enter an Order ID. ShopFlow can use one accessible **Next** control at a time to search up to 100 pages. It opens a single link from the matching row's Order cell only when the link name includes the exact ID and its HTTPS host/path remains inside the configured Seller Center Order area. It never falls back to clicking a row, button, or guessed target. It then verifies the same shop and exact ID, and reads only recognized line-item columns (product or SKU, quantity, and optional variant/line-item ID). Unknown columns such as buyer/contact data are not read. ShopFlow builds an ephemeral preview against its configured local Sheet headers; the SKU cell stays blank until a Sheet SKU lookup is connected. If the ID is absent, pagination is missing/ambiguous/repeating, the link is missing/ambiguous, header mapping is unclear, quantity is invalid, or a line-item key is missing, the adapter stops or marks the row for review. It does not click a Label, submit a change, or write Sheet data. This path is fixture-tested; its live Order link and detail layout have not been verified on a real Seller Center page.

If the gate is off, the profile is closed, AdsPower returns no CDP endpoint, Puppeteer cannot connect, no unique allowlisted tab exists, login/CAPTCHA/verification appears, the shop name cannot be matched exactly, or the table layout is unknown, the preview stops and reports the blocking stage for staff. It never starts or closes a profile in this preview flow. It disconnects its CDP client after the read and preserves the profile.

One US Seller Center profile was visually inspected in AdsPower. Its Manage orders list displayed the columns `Order`, `Customer`, `Items`, `Order status`, `Shipping method`, and `Delivery option`; the `Order` cell combined an order ID and a timestamp. The adapter accepts that summary header and extracts exactly one 15–24 digit ID from the `Order` cell while leaving `Customer` and `Items` unread. Ambiguous IDs stop the read. This visual observation has not verified the page's DOM/accessibility roles or a CDP run, and it does not establish that other shops use the same layout. The bulk worker now requires a unique detail link and recognized line-item fields before it merges. Live Seller Center selectors and line-item keys remain unverified on the owner's account. Inbox, listing, Label, shipping, and order changes remain unimplemented for live accounts.

The owner has reported that TikTok approved automation. The project does not contain a verifiable approval document or case reference, so this report alone does not auto-configure ShopFlow's target/scope gate. The local AdsPower order-read gate remains off by default and must be explicitly configured for the exact Profile, Shop, host, and supported read scope. Its tests use fixtures; the current live browser layout has not been verified.

## Seller Center notification policy

Live read preview recognizes an allowlist of informational notices: explicit new/updated feature or tool announcements, feature updates/introduction, “What’s new”, and the configured Vietnamese informational phrases. A non-modal informational banner with no controls can pass; a notice with one visible button can be dismissed only when its accessible role/name is exactly **Close**, **Dismiss**, **Not now**, **Đóng**, **Bỏ qua**, or **Để sau**. Multiple controls, a link, unknown content/role, or more than one modal stops the job. After a dismissal ShopFlow waits for the page, checks that the URL did not change, re-verifies the mapped shop, and requires the order table to remain recognizable. Only notice category, action, job ID, Profile/shop, timestamp, and idempotency key are logged; notice text is not persisted.

CAPTCHA, human/identity/security verification, 2FA, login again, suspicious/unusual activity, payment/Label purchase, shipping/cancel/refund/order-state confirmation, sending information, terms acceptance, new permissions, shop settings, policy warnings, and unknown or ambiguous notices move the preview to **Chờ nhân viên**. No challenge is solved. The job detaches its CDP client but keeps the Profile open. After staff handles a challenge manually, run a new diagnosis and preview; ShopFlow rechecks the selected Profile, shop, page, and table before reading again.

Notice handling is limited to standard accessible dialog/alert/banner surfaces. A page that does not expose its notice with recognizable accessibility roles, or changes structure, must be reviewed manually; no live Seller Center page has been verified in this project.

## Browser connection boundary

`integrations/adspower-profile.mjs` obtains a CDP endpoint only from the selected profile's AdsPower Local API response. `integrations/puppeteer-cdp-connector.mjs` uses `puppeteer-core.connect()` and never launches an independent browser. `integrations/adspower-browser-session.mjs` has separate paths for jobs that may open a profile and for preview reads that must attach to a profile AdsPower already reports as open. The preview path owns only its CDP attachment and never closes the profile.

`SELLER_CENTER_ALLOWED_HOSTS` accepts exact hostnames only. A configured `seller-us.tiktok.com` does not allow `tiktok.com`, `seller-uk.tiktok.com`, or any other subdomain. Obtain the actual hostname from the selected Profile's address bar before setting it. An open Profile or a CDP endpoint alone does not identify a Seller Center tab.

The Seller Center UI reader uses accessible roles, labels, and visible text. It does not read or export cookies, passwords, or login tokens, and does not bypass CAPTCHA, account verification, or access controls. The live browser-control adapter for messages, publishing, labels, and order changes remains disabled.

The separate `readOrders()` adapter can follow an accessible **Next** control until the final disabled page and stops on repeated pages, changed layout, conflicting order states, or a missing line-item ID when stable IDs are required. It has no fixed order-count limit. This method has not been connected to a live Start workflow or verified against a real Seller Center page; the enabled live route above still previews only the current visible page. The simulator's 100-item control is a local demo limit, not a live order policy.

`integrations/shipping-cost-policy.mjs` contains a read-only fee decision: its recent-history window defaults to 90 days and it requires comparable prior rows from the Sheet **Shipping** column with the same market, carrier, service, currency, weight, and dimensions. A current fee above the historical maximum, missing details, or no equivalent history blocks the decision. This decision is not connected to live Label purchase; the Shipping column is never updated by it. The actual Sheet column mapping and permitted Label action must be established before any live purchase workflow is enabled.

The Automation Center capability table is generated by the backend for order reads, Label, shipping, Inbox, listing, price, inventory, ads, refunds, cancellation, and shop settings. A scope listed in configuration is shown as a declaration only. The table does not mark an action as live verified until that adapter and the actual page have been verified; all live write capabilities remain unavailable. The provided Google Sheet IDs/tabs and Drive folder ID are listed in `.env.example` as non-secret reference values. The backend `.env` still needs Google OAuth and the Drive folder setting before Google checks or uploads can work.

The app does not expose or persist an AdsPower API key in workspace state. If Local API security verification is enabled, set `ADSPOWER_LOCAL_API_KEY` only in the backend `.env`; the adapter sends it as a Bearer header. If you do not want the server to make Local API calls, keep manual mode selected. For manual profile opening, use AdsPower's own **Open** control.

The API base is restricted to local HTTP hosts. AdsPower's documented default port is 50325; configure a different port only when the installed AdsPower version uses one. The app does not expose this local API to other machines.

## Profile and job workflow

In **Profile & hàng đợi**:

1. Refresh the list in AdsPower API mode, or enter profile ID/name in manual mode.
2. Select a profile and save its Shop, Marketplace, and Region mapping.
3. Mark **Cần đăng nhập thủ công** if the profile needs employee attention. Clear it only after signing in yourself.
4. Select the profiles and job type: order check, inbox, product research, listing preparation, or export.
5. Set **Số thao tác thành công cần đạt** and/or **Số dòng cần xử lý**. Choose whether to skip processed rows and whether to continue after an item or profile error.
6. Start the queue. The employee works in the visible browser and records a result only after checking it. Inbox replies, listing posts, order changes, labels, and shipping confirmations remain employee actions.
7. Pause, Stop, or export pending records from the queue. Export is a local CSV and contains job metadata and employee-entered result notes; do not put buyer details in those notes.

Profile states include ready, running, unavailable, needs manual login, and connection error. Per-item records store only outcome, employee verification, and a short non-buyer note.

## Manual order files and labels

- Download order CSV/XLSX from Seller Center yourself, then inspect it in ShopFlow. The importer reads the actual file headers; map the required Order ID and any fields explicitly before previewing.
- For CSV/TSV and text date values in XLSX, accepted values are an unambiguous `YYYY-MM-DD` date or an ISO 8601 timestamp with `Z` or an explicit `±HH:mm` offset. Ambiguous dates such as `05/06/2026`, invalid calendar dates, timestamps without a timezone, and numeric serials in CSV/TSV are rejected during preview with the source row and mapped header; confirmation remains blocked until corrected. XLSX numeric serials are converted only when the cell is genuinely date typed or has a date number format, using the workbook's 1900 or 1904 date system; a timezone-free timestamp is accepted only from such a typed/formatted XLSX date cell. Other numbers remain numbers. Excel's fictitious 1900-02-29 is rejected. The importer preserves the source calendar date and wall-clock time and does not use the server's local timezone or fill a missing/unreadable date with today's date.
- Import preview reports row counts and duplicates before a separate confirmation writes rows to local ShopFlow state. If the file has no line-item ID, the employee must confirm a fallback key based on Order ID and product/variant fields before import. Reimporting the same source key is idempotent.
- The existing order export keeps its 20-column header. It writes against the export schema, keeps `Xưởng`, `Tình trạng`, `Phí xưởng`, `Phí FF`, `Shipping`, and `Scan` out of generated values, leaves `Dimension` and `Shape` blank, and colors Order ID cells for shared package/tracking groups.
- For live Seller Center orders, employees download labels themselves and attach the local PDF/image to one selected order. Live label purchase and shipping confirmation remain disabled. The local simulator can create demo PDFs and offers an optional, separately confirmed Drive upload as described above.
- Buyer fields are held in server memory for up to 30 minutes to preview and build an explicitly requested order export. They are masked from the app state response and excluded from `data/state.json`, logs, job notes, and screenshots. The order workbook is streamed as a browser download and is not saved again under the server's `exports/` folder. After a restart or expiry, reimport the same file to rehydrate the temporary export data; stable idempotency keys prevent duplicate rows.
- Manually imported Label bytes are held in memory for up to 30 minutes and are not written to disk by that flow; reupload after expiry or restart. Simulator Label metadata remains in `data/seller-center-demo.json`, and its demo PDF can be regenerated after restart. Keep any employee-requested browser download in the approved shipping location.
- Recipient name, phone, address, email, and recipient note from a manual import are kept temporarily in memory for up to 30 minutes. `data/state.json` still stores Order ID, tracking, line-item data, and import/Label metadata; it does not store those recipient fields. Label file bytes are memory-only, while the Label's order key, Shop ID, Order ID, confirmed tracking, filename, and timestamp are persisted as metadata.

## Product research, messages, and SKU

- Product research saves criteria and employee-provided URLs/facts. It does not scrape Etsy, fetch Etsy metrics, or automatically download Etsy images. Images must be uploaded locally by an employee who confirms usage rights.
- The criteria Sheet tab can be read through the optional Google Workspace adapter when the owner configures and connects OAuth. Product inputs and Etsy content are not sent to OpenAI by this app; Etsy-source AI draft requests are blocked. Other manual-source AI drafts require explicit employee action and review.
- The Google SKU tab flow checks an exact Link mockup against both ShopFlow order lines and the configured order tab (Link mockup or Link SP). A match blocks a new SKU. The app cannot certify that the order tab contains complete history, so an employee must review the full history and confirm before allocation. Immediately before a new row is written, ShopFlow repeats the exact order check inside its serialized SKU write queue. Only the SKU and Link mockup cells are written; the action key and exact Link lookup make retries idempotent.
- Live messages are employee-entered tasks/drafts only. Simulator conversations can receive an employee-confirmed local demo reply; live messages are not read or sent by the app.
- There is no SKU management screen. SKU lookup belongs in the Google Sheet `SKU` tab. The app does not generate SKU locally; unresolved SKU remains blank or marked as waiting for Sheet lookup. A new SKU, if later approved for the workflow, uses `NAILYYYYMMDD.stt_trong_ngày` with a unique daily sequence.

## Google Sheets and Drive

The Google Workspace adapter is separate from TikTok/Etsy platform adapters. Existing server-side Google OAuth support is retained and remains optional. The current adapter uses Google OAuth for Sheets/Drive; it does not use an Apps Script URL. If Google is not configured, employees use local XLSX/CSV and local label files.

Before connecting OAuth, configure the spreadsheet/folder IDs and tabs below. No spreadsheet or Drive IDs are hard-coded as adapter defaults. OAuth connection checks read headers/metadata only; they do not write orders. Google Sheet order writes remain locked until the actual headers, mapping, preview, and stable idempotency key are confirmed. The current build does not set those confirmations, so a configuration flag cannot unlock the write path.

The order-writer implementation is prepared behind a separate default-off `GOOGLE_ORDER_WRITES_ENABLED=false` switch. When enabled, the new RPA order-sync route can append mapped rows after the app merge, using `data/order-sheet-write-journal.json` for hashes, target sheet, status, and timestamps and Sheet markers for uncertain-write reconciliation. An exclusive local lock file serializes cooperating ShopFlow instances using the same journal path; this does not cover the Sheets UI or other clients and has not been stress-tested across processes. Corrupt journal, uncertain append, missing marker, or metadata-capacity condition fails closed and requires review; the app never retries an uncertain append automatically. Rows and developer-metadata markers use one Sheets `batchUpdate`. Metadata visible to the connected Google project is estimated, but Google’s atomic rejection remains the final guard. The writer has only been tested with fakes/fixtures, not the real spreadsheet or independent Google writers/manual edits. When the switch is off or Google OAuth is disconnected, orders still update in ShopFlow and the UI explicitly reports that the Sheet was not updated.

Set `GOOGLE_REDIRECT_URI` to the exact callback registered in Google Cloud, normally:

```text
http://127.0.0.1:4174/api/integrations/google/callback
```

In the **ShopFlow Internal** Google Cloud project, open **Google Auth Platform → Clients**, create an OAuth client of type **Web application**, and add that callback as an authorized redirect URI. Google requires an exact URI match. Put the resulting `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` directly into the local backend `.env`; never paste the secret into chat or `public/`. Enable the Sheets and Drive APIs needed by this app, then connect the Google account in ShopFlow Settings and run **Kiểm tra kết nối · chỉ đọc**. The app requests Sheets and `drive.file`; an existing Drive folder may not be available under `drive.file` until the account grants that specific folder to the app. Keep the narrower scope and resolve folder access explicitly. See the [Google OAuth web-server guide](https://developers.google.com/identity/protocols/oauth2/web-server) and [Drive scope guide](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).

Read-only inspection through a separate connected Google account on 2026-12-17 found the expected `#Order_T12` tab (sheet ID `755700595`) with 35 headers matching the current order reference, the `SKU` tab with `SKU` and `Link mockup` as its first two headers, and the `Tiêu chí` and `IDEA NAIL` tabs in the supplied Idea spreadsheet. The supplied Label Drive ID resolves to a folder. This does not establish that ShopFlow's backend OAuth account can access those resources, that hidden columns are known, or that the folder permits uploads. Run the backend's read-only check after OAuth is configured; do not enable writes based on this external inspection.

`APP_ENCRYPTION_KEY` protects the Google refresh token stored in `data/google-token.enc`. Generate a 32-byte key in PowerShell with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Keep the same key after connecting OAuth. Do not copy the generated value into chat or logs.

The Orders screen provides a local mapping preview against the configured header list, excludes columns recorded as hidden, leaves the manual fields plus Shape/Dimension blank, and marks duplicate or ambiguous line-item keys. The mapped XLSX fallback follows the current configured header order. `order-import-template.xlsx` is not present in this repository, so template parity still needs that file. Google order writes remain locked because the actual remote line-item key and idempotency behavior have not been verified. The configured `#Order_T12` and `SKU` headers were inspected read-only; no order or SKU rows were written during development.

Drive Label upload remains a separate employee-confirmed action. Preview searches the stable shopflowLabelKey Drive appProperties, returns each matching file's parents, and verifies that the same-key file is in the selected folder. If it is in another folder, ShopFlow reports its ID, URL, and parent IDs, blocks recovery/upload, and asks staff to resolve it; the app never moves or copies it. A different file with the same name is shown as a collision and is never overwritten. The upload intent is persisted before the Drive call. After Drive returns, ShopFlow persists both file ID and URL before applying the order/simulator update, then persists uploaded only after that update succeeds. Failures remain recoverable using the same key, including after local Label bytes expire when Drive already has the file. Only Labels whose source is the local Seller Center simulator update simulator state. No Drive upload was performed during development.

## Environment variables

The `.env.example` file has blank OAuth credentials and includes the supplied Orders/Idea spreadsheet IDs, tabs, and Label Drive folder ID as non-secret reference defaults. The active `.env` must be configured separately. Configure only the connections the owner intends to use:

- `HOST`, `PORT`: server bind address and port. `HOST` accepts only `127.0.0.1`, `localhost`, or `::1`; startup is blocked for a LAN address.
- `DEMO_STEP_DELAY_MS`: pause between local simulator steps, from 0 to 2000 milliseconds; defaults to 180 ms.
- `ADSPOWER_LOCAL_API_BASE`: local AdsPower Local API URL. No API call is made in manual mode.
- `SELLER_CENTER_ALLOWED_HOSTS`: comma-separated exact Seller Center hostnames observed in the chosen Profile's address bar. No wildcard, parent-domain, or subdomain matching. Leave blank until observed; this setting does not enable live access.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_ENCRYPTION_KEY`, `GOOGLE_REDIRECT_URI`: optional Google OAuth.
- `GOOGLE_ORDERS_SPREADSHEET_ID`, `GOOGLE_ORDERS_TAB`, `GOOGLE_SKU_TAB`: order and SKU reference.
- `GOOGLE_IDEAS_SPREADSHEET_ID`, `GOOGLE_IDEA_CRITERIA_TAB`, `GOOGLE_IDEA_TAB`: product criteria and IDEA export reference.
- `GOOGLE_DRIVE_FOLDER_ID`: optional owner-configured Drive folder.
- `OPENAI_API_KEY`, `OPENAI_MODEL`: optional manual-source product copy drafts. Etsy-source content is blocked from this path.

TikTok/Etsy API credentials are intentionally omitted from the example: those platform API and UI workers are disabled.

## Platform permissions and live automation

The shop owner has stated in conversation that TikTok approval exists and describes it as broad, without quantity or value limits. This statement is not evidence that every individual live action is covered. No approval document or case reference was present in the project materials reviewed, so no action-specific permission has been independently verified. The Seller Center reader remains disabled by default and requires its configured permission reference, exact target/scope, and observed hostname. Configuration is not a document verifier; any live action must be covered by applicable written permission for the relevant account, marketplace, data, browser method, and notice handling. The order reader and notice classifier have not been verified against a real Seller Center page. Google Sheet writing is separately disabled by default.

The platform terms reviewed for this implementation were:

- [TikTok Shop Seller Terms](https://seller-us.tiktok.com/university/article/agreement?identity=1&knowledge_id=10019500): automated access through bots/spiders/scrapers requires express written permission under the referenced Seller Terms.
- [Etsy Terms of Use](https://www.etsy.com/legal/terms-of-use): automated agents may be conditioned or restricted, and scraping/crawling without express permission is prohibited. Etsy's page also identifies a future version effective December 16, 2026; recheck the terms before any future launch.
- [Pinterest Terms of Service](https://policy.pinterest.com/en/terms-of-service) and [Developer Guidelines](https://policy.pinterest.com/en/developer-guidelines): automated access and actions are subject to permission and developer-policy limits. Pinterest is not enabled in this project.

Do not bypass CAPTCHA, login verification, 2FA, warnings, rate limits, anti-bot controls, or access restrictions; do not rotate proxies to avoid limits; do not conceal automation. Stop the job and ask an employee to handle any challenge, warning, or unexpected page.

No Pinterest Automation V2 source was found in the project folders reviewed. The AdsPower adapter in this project is a separate implementation; no code is represented as reused from the Pinterest tool. Nearby AdsPower/Meta/Facebook code was not relabeled as Pinterest code.

## Remaining confirmations

- Confirm each AdsPower profile ID and its Shop/Marketplace/Region mapping with the employee who owns it.
- Confirm the Google Sheet header mapping, SKU product key, and write idempotency before enabling Sheet writes. The order writer uses an atomic batch with line-item metadata and a durable local journal; it is controlled by `GOOGLE_ORDER_WRITES_ENABLED=false` by default. The user-provided order/IDEA spreadsheet IDs and `#Order_T12` tab are prefilled in `.env.example`.
- Confirm the 20-column order export header against the current template before changing its mapping.
- TikTok: the owner reports broad approval, but this does not configure the ShopFlow gate automatically. The app has a gated AdsPower RPA reader that merges a complete recognized order scan into local ShopFlow state and notifies the Shop/Profile and number of new orders. Its end-to-end behavior is fixture-tested, not validated against a live Seller Center DOM. Google Sheet append is prepared behind `GOOGLE_ORDER_WRITES_ENABLED=false` by default and has not been verified against the real Sheet. Inbox, listing, Label, shipping, order changes, Etsy, and Pinterest live workflows remain unimplemented/disabled.
- Local profile/shop mapping and AdsPower connectivity are runtime state, so check them in ShopFlow before each live preview. The read-only hostname check can confirm CDP reachability and observed tab hosts; it does not verify Seller Center shop identity or order data. Never use a previously observed hostname as a substitute for the current allowlist and shop checks.

Approval references explicitly marked sample, invalid, dummy, or placeholder are rejected by the live preview gate. A passing reference is an operator configuration check; ShopFlow cannot authenticate the document. A chat description without a traceable reference does not make the gate ready.

## Local RPA read test

Set `SELLER_CENTER_LOCAL_READ_TEST_ENABLED=true` and the exact mapped `SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID`, `SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID`, and `SELLER_CENTER_LOCAL_READ_TEST_HOST` in the server process environment, then restart ShopFlow. In **Profile & hàng đợi**, use the dedicated RPA card, available only for that configured Profile/Shop. **Đọc trang Orders · tối đa 12 dòng** reads the current page; **Quét tất cả đơn · preview Sheet** reads all recognized pages/details and builds a preview only; **Quét & cập nhật đơn · ShopFlow / Sheet** reads the complete result, merges it into local ShopFlow state, and reports “Có N đơn mới tại [Shop] · Profile [name]” or that there were no new orders. It also states clearly if Google Sheet is not updated. The sync allows at most 5,000 orders and 500 pages, and stops without merging if layout, shop, order link, pagination, detail, or return-to-list verification is uncertain. App data is masked; SKU stays in the Sheet workflow. Google Sheet writing requires a separate `GOOGLE_ORDER_WRITES_ENABLED=true` and connected Google OAuth; it is off by default. The fixture tests do not prove the live Seller Center selectors, line-item keys, or Sheet mapping. To exercise one order, keep the same mapped Profile on the Orders list, enter an Order ID, and press **Mở đơn & preview**.

For a `Kiểm tra đơn` queue job on the exact configured Profile/Shop, a separate **Đọc đơn → ghi Sheet → dừng job** action appears only when the local RPA gate, Google order-write gate, and Google OAuth connection all report ready. It runs the complete scan and existing idempotent Sheet writer, then marks the job completed only when pagination is complete and the writer confirms written or duplicate rows. If a gate is off, a layout/schema check fails, or the write result is uncertain, the job does not report completion and is not automatically retried. A profile opened by the job is closed after success; a profile already open before the job is left open. This path has fixture tests only and has not been run against Seller Center or a live Sheet.

This worker attaches only to an already-open Profile, selects an exact `/order` tab on the allowlisted host, observes passive notices without clicking, verifies the mapped shop name, and disconnects CDP without closing the Profile. For a non-empty scan, open **All** in Seller Center Orders first; an empty status filter can return zero rows. Fixture tests cover order pagination/detail parsing, deduplication, app merge, and Sheet-write-off behavior. They do not establish correctness on a live Seller Center or real Sheet. The worker only covers the implemented read-and-sync path; it does not replace staff for Label, messaging, listing, shipping, or other Seller Center actions. Leave the gate off outside a supervised local test.

## Shop verification and stop behavior

- Manual job results still require the employee to confirm that the visible Seller Center shop matches the profile mapping. The dedicated order-sync job validates the configured Profile/Shop and Seller Center shop before it reads; a mismatch or uncertain page stops the sync. A mismatch action for a manual job records the reason for review.
- A profile job remains in `closing` until AdsPower confirms its close request. If closing fails, the job stays in `close_error` and blocks the sequential queue until an employee retries the close.
- Stopping a run cancels its queued jobs and waits for in-flight profile opening/closing to reach a safe result. After that, the coordinator resumes a queued job from another run.
- The order-file workflow retains the existing explicit header mapping, duplicate preview, confirmation, and local XLSX export. Available temporary labels can be opened/downloaded from the ShopFlow order workspace; label bytes expire from server memory after 30 minutes.
