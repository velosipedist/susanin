# Map display, geocoding and routing options for Susanin (Ticket #117)

**Date:** 2026-12-28
**Repo:** `velosipedist/susanin` (worktree `research/map-routing`)
**Scope:** Options research for the **admin-only** map surface inside the Telegram Mini App (`/session:map`): displaying/authoring Tour-scoped admin-only waypoints, geocoding/search, and later walking/coach feasibility checks for Hong Kong tours. Learner-facing maps are out of scope. Prices in **USD** unless noted; all pricing/limits checked **2026-12-28** and can change. Eligibility/commercial-use restrictions below are facts from provider terms; recommendations are labelled as such.

**Repository/operational assumptions (from repo + parent context):** ~1 GB RAM VPS, roughly 400 MB already used by other services, leaving ~200–600 MB free; single Node process + SQLite; static SvelteKit SPA builds (production built off-VPS per ADR 0004; temporary Piku builds on-VPS with 512 MB heap cap per ADR 0008); Caddy + systemd single-origin target; current Telegram delivery is an inline `web_app` button opened from the bot, HTTPS required ([README.md](../../README.md), [.env.example](../../.env.example), [ADR 0004](../adr/0004-caddy-systemd-single-origin.md), [ADR 0008](../adr/0008-temporary-piku-isusanin.md), [CONTEXT.md](../../CONTEXT.md)).

---

## Executive summary / recommendation

**Recommendation (MVP, admin-only):** render the map with **MapLibre GL JS + OpenFreeMap public styles** (no API key, free, commercial use allowed, no VPS load) and lazy-load it only on `/session:map`; store waypoints as Tour-scoped admin-only metadata (coordinates + source + optional `GeoAddress`) and render them as GeoJSON. For Hong Kong address/building search use the **free official HK data** (CSDI Location Search API / ALS, bilingual, plus the downloadable ALS GeoJSON for later offline validation); let admins add/move points on the map and use simple Haversine checks for MVP. This avoids tokens, avoids VPS memory pressure, and avoids geocoder storage restrictions. [1][21][22][51][53][55]

**Recommendation (validation/routing, later):** do **not** self-host routing or geocoding on the 1 GB VPS. Call an external API from the Susanin backend on admin action: **OpenRouteService Standard (free)** for walking + `driving-hgv` with `vehicle_type: bus` and height/width/length/weight/axle restrictions + isochrones (2,000 directions/day, 500 isochrones/day), or **Mapbox Directions** (`walking`, `driving` with `max_height`/`max_weight`) if the project chooses the Mapbox stack. Treat results as **advisory only**: HK coach access includes permit/prohibited-zone rules and physical limits that generic OSM routing does not fully capture (e.g. Luk Keng Road and Huanggang Port height/coach prohibitions). [1][4][5][34][35][36][60][61]

**Fallback/paid options:** if a commercial SLA or richer POI search is needed, **MapTiler Flex ($30/month)** is a simple step up from free (but Free is non-commercial only, and MapTiler prohibits server-side caching/proxying without a custom agreement); **Mapbox full stack** is viable only if both map and geocoding are Mapbox (Mapbox Geocoding responses may only be used with a Mapbox map; Mapbox has no free permanent geocoding; Search Box POI search is not supported in Hong Kong). **Self-hosted map fallback:** a Hong Kong PMTiles cutout from Protomaps served as a static file with HTTP Range requests from nginx (no tile-server process, no API key). [1][2][3][10][11][30][31]

**Key blockers/risks:** MapTiler/GraphHopper free plans are non-commercial; Mapbox temporary geocoding cannot be stored/cached and permanent geocoding has no free tier; Mapbox Search Box covers only US/Canada/Europe and lacks Chinese; public Nominatim/OSM tiles are unsuitable for product use/offline; Telegram WebView WebGL/performance and token/referrer behaviour need real-device testing. [1][2][3][10][24][25][32][33][39]

---

## Comparison tables (verified facts, checked 2026-12-28)

### 1) Map rendering / tiles

| Option | Client licence / token | Free tier and paid (USD) | Attribution | Offline / caching terms | 1 GB VPS fit / notes |
|---|---|---|---|---|---|
| **Mapbox GL JS + Mapbox styles/tiles** | GL JS v2+ is **Mapbox TOS** (not OSS; v1.13 and earlier BSD-3); active Mapbox account + public `pk` token required. Public tokens are visible in client; URL restrictions are best-effort. [6][7][8][9] | **50,000 map loads/month free**; $5/1k (50k–100k), $4/1k (100k–200k), $3/1k (200k–1M), $2.50/1k (1M–5M), sales above. [1] | Mapbox logo + “© Mapbox © OpenStreetMap Improve this map”; logo/style cannot be altered. [7] | No browser offline-map allowance in GL JS; offline mobile Maps SDK has separate pricing/guide. [1] | External SaaS; zero VPS load; token exposure + Mapbox-account dependency; only Mapbox geocoding/API use with Mapbox map. [2][6] |
| **MapTiler Cloud + MapTiler SDK JS or MapLibre** | SDK JS BSD-3 (core MapLibre); API key required; origin restriction recommended. [16][17] | **Free: $0, non-commercial only**, 5k map sessions/mo, 1k search sessions/mo, 100k API requests/mo, 1 key, 5 GB storage/1 file, MapTiler logo. **Flex: $30/mo**, 25k sessions, 3k search sessions, 500k API requests; extra $2.50/1k sessions, $0.15/1k API requests. [10][11] | “© MapTiler” (logo on Free) + “© OpenStreetMap” links required; small-screen attribution may be one-tap popup. [12] | End-user temporary personal cache allowed; **server-side cache/proxy prohibited** without custom agreement; individual users must call MapTiler directly; bulk map export prohibited. [11] | External SaaS; zero VPS load; free tier blocked if Susanin is commercial; stolen key can suspend free maps or bill paid overage. [10][11][17] |
| **MapLibre GL JS + OpenFreeMap public instance** | MapLibre BSD-3; **no token/key/cookies/registration** required. [19][20][21] | **$0**, “no limits on the number of map views or requests”; commercial use allowed; no SLA. [21][22] | Required: © OpenMapTiles + “Data from OpenStreetMap”; OpenFreeMap credit requested but optional; MapLibre adds automatically. [21][23] | Offline downloads allowed only within **3,000 tiles / 50 MB per user-started download**, ≤4 parallel requests, unique User-Agent (web Referer sufficient). ToS may change. [21][22] | External public instance; zero VPS load; best MVP fit; no SLA → keep static-tile fallback. |
| **MapLibre + self-hosted PMTiles basemap** | MapLibre BSD-3; Protomaps software BSD; **no token**. [20][30][31] | Software $0; pay only storage/bandwidth (could use VPS disk or object storage). | OSM attribution + ODbL notice required for the Produced Work. Full planet PMTiles ~120 GB; extract region with `pmtiles extract`. [31] | PMTiles is read-only single file served via HTTP Range requests; can be cached/packaged offline; no tile server process needed. [30] | Best self-host fallback: static file via nginx; no Node memory; build HK cutout off-VPS (VPS disk/bandwidth cost; measure actual HK size). |
| **OSM raster tiles (`tile.openstreetmap.org`)** | No token; but usage policy applies. [24] | $0 donated servers; best-effort, no SLA; blocking possible. [24] | Visible OSM attribution; valid User-Agent/Referer; no hiding attribution. [24][27][28] | Must honour cache headers (or ≥7 days); **bulk download/prefetch/offline prohibited**; no `no-cache` requests. [24] | External; zero VPS load, but **not suitable** for production app or offline field use. [24] |

### 2) Geocoding / search

| Option | Token | Free tier / paid (USD) | Storage/caching & use restrictions | HK fit / notes |
|---|---|---|---|---|
| **Mapbox Geocoding API v6** | Mapbox token. [2] | Temporary: **100k req/mo free**, then $0.75/1k (100k–500k), $0.60/1k (500k–1M), $0.45/1k (1M–5M). Permanent: **no free tier**, $5/1k (1–500k), $4/1k (500k–1M), sales above. [1] | Temporary results **cannot be cached/stored**; permanent allows storage but own use only, no distribution/sublicense; **responses may only be used with a Mapbox map**; default rate limit 1,000 req/min. [1][2] | v6 **no longer provides POI data**; Search Box API for POIs covers **US/Canada/Europe only** and supported languages exclude Chinese. Geocoding language list includes `zh_Hant`, `zh_Hans`, `en`; good for addresses/places, weaker for HK POI search. [2][3] |
| **MapTiler Search & Geocoding** | MapTiler API key. [14] | Free: non-commercial; 100k API requests/mo and 1k search sessions/mo; Flex $30/mo. [10][11] | Search results may be used outside the Service; bulk geocoding allowed with attribution; end-user temporary cache allowed; no server-side cache/proxy. [11] | OSM-based (response shows `ref: osm:...`, © MapTiler © OSM); supports languages, bbox/proximity, POI categories, batch (≤50). Feature IDs are not stable (change on re-index). [14] |
| **HK official CSDI Location Search API & ALS** | No key in documented public endpoints (spot-checked 2026-12-28). [53][55] | $0; data.gov.hk/CSDI terms allow commercial + non-commercial use with attribution + indemnity, “as is”. [54][56] | CSDI warns not to send large request volumes in a short period; API version may change/old version removed without notice. ALS dataset downloadable monthly (GeoJSON/XML/JSON). [53][55] | Bilingual EN/繁中 address records; ALS returns lat/lon, GeoAddress, building/street/district; **mostly 2-D (street + building no./name), flat/floor (3-D) only for public housing estates**; not exhaustive, new buildings lag, includes rural descriptions. [55][57] |
| **Nominatim public OSM instance** | No key; requires identifying UA/Referer. [25] | $0 donated capacity; no SLA. [25] | **Max 1 req/s per app**, no autocomplete, no systematic/bulk queries, cache results, must be able to switch service without app update, apps should proxy + cache; ODbL share-alike. [25][29] | Not suitable for product autocomplete or bulk validation; self-host needs **≥2 GB RAM** so not on this VPS. [25][26] |
| **Google Geocoding API (baseline)** | Billing-enabled Google Cloud project + API key. [48] | **10k events/mo free**; $5/1k (cap–100k), $4/1k (100k–500k), $3/1k (500k–1M), $1.50/1k (1M–5M), $0.38/1k (5M+). [49] | No scraping/bulk extraction; **no caching** except as permitted in Service Specific Terms; **must not be used with/near a non-Google map**. [50] | Good commercial baseline, but incompatible with MapLibre/OSM map display and caching/storing waypoints. [50] |

### 3) Routing / distance / isochrone

| Option | Profiles / coach capability | Free tier / paid (USD) | Key limits and terms | 1 GB VPS fit |
|---|---|---|---|---|
| **Mapbox Directions API** | `driving-traffic`, `driving`, `walking`, `cycling`; **no dedicated truck/coach profile**; driving accepts `max_height`, `max_width`, `max_weight` (coverage varies by region), not length/axle; up to 25 coordinates. [4] | **100k req/mo free**, then $2/1k (100k–500k), $1.60/1k (500k–1M), $1.20/1k (1M–5M). [1] | 300 req/min; results display on a Mapbox map for Isochrone; Matrix/Isochrone also 100k/mo free. [1][4][5] | External SaaS; zero VPS load. |
| **Mapbox Isochrone API** | `driving-traffic`, `driving`, `walking`, `cycling`; max **4 contours**, **60 min**, 100 km; 300 req/min. [5] | 100k req/mo free, then $2/1k. [1] | **Results must be displayed on a Mapbox map** using Mapbox libraries/SDKs. [5] | External SaaS; zero VPS load; not usable with MapLibre display. |
| **MapTiler Directions API** | `car`, `truck` (weight, height, length, axleLoad, hazmat, topSpeed, avoidances), `bicycle`, `pedestrian`; up to 3 alternates. [15][18] | Included in MapTiler API requests: **1 route = 8 requests**; Free 100k req/mo only if non-commercial; Flex $30/mo gives 500k req/mo (~62.5k routes). [10][11] | New production API (release 2026-12-16); **no Matrix or Isochrone yet** (“coming” as of 2026-12-14); primary docs do not name the routing engine (no confirmed Valhalla/GraphHopper attribution). [15][18] | External SaaS; respects MapTiler direct-request/API-key rules. [11] |
| **OpenRouteService (HeiGIT) Standard** | `driving-hgv` with `vehicle_type: bus`/`hgv` and length, width, height, axleload, weight, hazmat; walking profiles; isochrones + matrix + routing. [34][36] | **Free Standard**: Directions 2,000/day (40/min), Isochrones 500/day (20/min), Matrix 500/day (40/min), Geocoding 3,000/day (100/min); Collaborative plan higher for eligible orgs; On-Premise self-host. [34][38] | Hosted caps: 50 route waypoints, 150 km with avoid areas (avoid polygon area 200 km²), isochrone driving 1 h (foot 20 h), matrix 3,500 OD cells; default snap radius 350 m. [35][37] | External SaaS; zero VPS load; call from backend to keep key server-side (recommended). |
| **GraphHopper hosted** | Routing, Matrix, Isochrone, Geocoding, Map Matching; engine supports car/bike/foot/**truck/bus** profiles. [39][41] | Free €0: **500 credits/day**, 5 locations/request, **non-commercial only**, limited profiles/no flexible mode; Basic €69/mo (5k credits/day); Standard €199/mo; Premium €479/mo. [39] | Prices EUR ex-VAT; paid plans white-label optional; engine Apache 2.0. [39][41] | External SaaS or self-host Java server (Apache-2.0 engine; see ORS/Valhalla build numbers for sizing). [40][41] |
| **OSRM demo (`router.project-osrm.org`)** | Demo car/foot/bike profiles; no coach/height model. [42] | $0; **reasonable non-commercial use only**; max **1 req/s**. [42] | No uptime/latency/data-update guarantees; profiles differ from defaults. [42] | Self-host OSRM: planet car runtime ~**123 GiB RAM**; sizes scale linearly with extract size; build disk/RAM larger. Not for shared 1 GB VPS. [43] |
| **Valhalla / ORS self-host** | Valhalla: auto, truck (width/height/weight checks), bus, pedestrian, bicycle; isochrone, matrix, optimization, map matching. ORS: driving-hgv/bus etc. [36][44][45] | Software $0; Valhalla MIT; ORS open source. [34][44] | Build is resource-heavy: Valhalla small-country example (Belgium) needs 0.5–1 GB data download, **16 GB RAM**, 20 GB storage; planet ~85 GB data, ~550 GB storage, 64 GB+ RAM; serving reads tiles from disk. [46] | **Do not run on the Susanin VPS**; if ever needed, build tiles off-box and serve on a separate VM. |

---

## Geocoding/search findings (Hong Kong)

**HK addressing quirks (primary sources).** Hongkong Post’s local address order is flat/room + floor → building name → building number/street → district → region; **Hong Kong has no postal-code system** (leave blank or use `000`/`0000`/`000000`/`HKG` if a form forces one); local mail may be Chinese, international mail must use Roman letters/Arabic numerals. [58] Official ALS/CSDI data mirrors this and shows why simple street-number geocoding fails: **one building can have several textual addresses sharing one 19-character GeoAddress** (the ALS data dictionary example for Hankow Centre lists 1C Middle Road, 4A Ashley Road, 47 Peking Road and 5–15 Hankow Road under the same GeoAddress). [57]

**Official HK address services (verified).** The old Hong Kong GeoData Store ceased on 2023-08-01 and was replaced by the CSDI Portal; LandsD directs address/building lookup to the **Address Lookup Service (ALS)** and **GeoAddress Finder**, and publishes a **Location Search API**. [51][52][53][55] A spot-check on 2026-12-28 of `https://www.als.gov.hk/lookup?q=...` returned English + Chinese premises names, GeoAddress, and WGS84 latitude/longitude; the CSDI Location Search API returned `x`/`y` in HK1980 grid coordinates (not WGS84), so any use with MapLibre needs conversion. [53][55][57] ALS caveats from the dataset description: addresses are mostly 2-D (street + building number + building name); flat/floor-level 3-D records exist only for public housing estates; coverage is **not exhaustive** and new buildings may lag; some rural descriptions are unofficial. [55] Licence: data.gov.hk and CSDI terms permit commercial and non-commercial reuse, requiring clear attribution to the Government/CSDI/DATA.GOV.HK, preservation of IP notices, an indemnity, and acceptance of “as is”/no-warranty terms. [54][56]

**External geocoder caveats for HK.**
- **Mapbox:** Geocoding v6 supports Traditional Chinese (`zh_Hant`) and English, but no longer returns POIs; POI search moved to Search Box, which is only supported in the **US, Canada and Europe** and whose supported query languages **do not include Chinese**. Temporary geocoding cannot be stored; permanent geocoding has no free tier and results may only be used with a Mapbox map. [1][2][3]
- **MapTiler:** OSM-derived global geocoder with POI categories, bbox/proximity, language preference, batch up to 50; search results may be used outside the service (with attribution) and bulk geocoding is allowed, but server-side caching/proxying of service content needs a custom agreement and end-user caching is personal/temporary only. Free plan is non-commercial. [10][11][14]
- **Nominatim public:** the usage policy forbids autocomplete and systematic/bulk geocoding, caps at 1 req/s per application, requires caching, and says apps must be able to switch away without an app update; it also says LLM-generated/code platforms must not present the public API as a generic geocoding service. It is acceptable only for very small, end-user-triggered lookups, not as a product dependency. [25]
- **Google (baseline):** $5/1k after 10k free events/month; terms prohibit caching (unless Service Specific Terms allow) and prohibit use with/near non-Google maps. [49][50]

**Recommendation:** for HK waypoint authoring, use official ALS/CSDI lookup (or the downloadable monthly ALS GeoJSON) as the primary address/building search and validation source, with attribution; use map-click picking as the always-available fallback. Use MapTiler/Mapbox only if a concrete need for POI/landmark search justifies their terms and cost; if using MapTiler with the OpenFreeMap basemap, call the API from plain MapLibre/client (or backend where allowed) rather than using MapTiler SDK with a non-MapTiler basemap, because the JS Module terms require a custom agreement for alternative basemaps. [11][13][54][56]

---

## Map rendering findings

**Mapbox vs MapLibre.** Mapbox GL JS v2+ is proprietary under Mapbox’s TOS and requires an active Mapbox account plus a public access token; v1.13 and earlier are BSD-3. MapLibre GL JS is BSD-3, has no token/account requirement, and is documented as a WebGL vector-tile renderer. [8][19][20] Mapbox requires the Mapbox logo and text attribution whenever Mapbox styles/data are used, including when Mapbox data is rendered with another library. [7] MapLibre’s OpenFreeMap quick-start explicitly describes migrating from Mapbox GL JS to MapLibre. [23]

**Measured client bundle sizes (unminified-ish dist files from unpkg/telegram.org, fetched 2026-12-28; gzip, not brotli):**

| Asset | Raw bytes | gzip bytes |
|---|---:|---:|
| MapLibre GL JS 6.23.1 `maplibre-gl.mjs` | 1,040,808 | 271,215 |
| MapLibre GL JS 6.23.1 worker | 506,836 | 144,521 |
| MapLibre GL JS 6.23.1 CSS | 71,325 | 10,205 |
| Mapbox GL JS 3.37.1 `mapbox-gl.js` | 1,953,622 | 537,790 |
| Mapbox GL JS 3.37.1 CSS | 42,103 | 5,752 |
| MapTiler SDK JS 5.1.0 `maptiler-sdk.mjs` | 683,996 | 171,201 |
| Telegram `telegram-web-app.js` | 127,770 | 20,951 |

Sources: unpkg package files and Telegram JS URL (measured 2026-12-28). [62][63][64][65] **Takeaway:** Mapbox GL JS is roughly 2× MapLibre’s raw/gzip JS; MapLibre v6 is ESM-only and needs a separate worker URL (e.g. Vite/SvelteKit `?worker&url` + `setWorkerUrl`). [19]

**Licensing/attribution summary.** OSM data is ODbL: credit OpenStreetMap and make ODbL clear (e.g. link to copyright page); interactive maps need visible attribution (can be collapsed but must remain discoverable); geocoders/routing engines using OSM data and apps incorporating them must credit OSM; databases produced from OSM may trigger share-alike. [27][28][29] OpenFreeMap requires OpenMapTiles + OSM attribution and requests OpenFreeMap credit. [21] MapTiler requires “© MapTiler” (logo on Free) + “© OpenStreetMap” links. [12] Google/Mapbox restrictions are noted above. [7][50]

**Token exposure and key handling.** Mapbox states any token in a public webpage/source is visible to anyone; public `pk` tokens may be URL-restricted, but restrictions are best-effort, do not support wildcards/IPs/default tokens, and fail with `noreferrer`/`same-origin` referrer policies or some privacy blockers; secret `sk` tokens must never reach the client. [6] MapTiler keys are unsecured by default and should be restricted by allowed HTTP origin; a compromised free-plan key can suspend maps for the rest of the billing period, and paid-plan abuse is billable. [17] Because the map surface runs in Telegram’s WebView, verify on real iOS/Android/desktop Telegram that Mapbox/SDK requests actually send the `Referer`/`Origin` required by restrictions before relying on them; OpenFreeMap/PMTiles avoid this problem entirely. [6][17][32]

---

## Routing, distance and coach-feasibility findings

**What the APIs actually offer.** Mapbox Directions has walking/cycling/driving and can enforce `max_height`/`max_width`/`max_weight` on driving routes (with “coverage for road height restriction may vary by region”), but has no dedicated coach/bus profile and no length/axle parameters. [4] MapTiler’s new Directions API has a `truck` profile with weight/height/length/axleLoad/hazmat and pedestrian/bicycle/car profiles, but no Matrix or Isochrone yet and no named engine in primary docs. [15][18] ORS exposes `driving-hgv` with `vehicle_type: bus` and full dimensions/axles/hazmat, plus walking, isochrones, matrices and snapping; its hosted free quotas are the most generous for this use case (2,000 directions/day, 500 isochrones/day). [34][36][37] GraphHopper’s engine supports truck/bus profiles and isochrones, but its hosted Free plan is non-commercial only. [39][41] The OSRM demo server is non-commercial, 1 req/s, with no guarantees, and its profiles do not model coach dimensions. [42]

**Hong Kong coach feasibility caveat (verified).** HK road signage includes width, height, axle-weight, gross-weight, length and “no buses or coaches” bans, and commercial vehicles may be subject to additional bans and stopping/parking restrictions. [59] Specific HK examples show why a routing result cannot be treated as permission: from 2026-10-12 part of the Huanggang Port cross-boundary coach pick-up/drop-off area is a prohibited zone for all vehicles over **3.4 m** high (24h, permits excepted); Luk Keng Road is a prohibited zone for vehicles over **5.5 t**, buses, tourist coaches and public light buses (except scheduled), with TD able to issue permits for coaches of **29 seats or fewer** in off-peak periods. [60][61] Routing profiles only know what is mapped in OSM (coverage varies), not permit schemes, coach parking/loading rules or temporary notices. [4][35]

**Recommendation for validation (not authoritative):**
1. Store the waypoint’s chosen coordinates, display name, source (manual/ALS/CSDI/OSM), `GeoAddress` if available, and timestamp; don’t store external provider responses where ToS forbids it.
2. Check the point is within a small distance (e.g. a few tens of metres; ORS default snapping radius is 350 m) of the routable network and return the snapped point to the admin for confirmation; flag points that fail to snap. [35][37]
3. Cross-check HK address/building names against ALS/GeoAddress and show whether the match is 2-D-only (no flat/floor) or approximate. [55][57]
4. For walking/coach feasibility, call ORS (or Mapbox if chosen) with explicit walking and bus/HGV parameters, display distance/time and route geometry, and show a clear “advisory — check TD permits/height/weight/coach restrictions” warning; never auto-certify coach access. [4][36][59][60]
5. Use isochrones to visualise walking catchments (ORS walking isochrones up to 20 h on hosted API; Mapbox max 60 min and requires Mapbox map). [5][35]

---

## Telegram Mini App / WebView / mobile performance

**Launch modes and HTTPS.** Telegram supports seven launch routes: main Mini App from the profile button, keyboard button, inline button, menu button, inline mode, direct link, and attachment menu. Current Susanin uses an inline `web_app` button; direct links (`https://t.me/botusername?startapp` or `https://t.me/botusername/appname`) are an alternative shortcut. Inline-mode and direct-link Mini Apps have no chat access; inline-button Mini Apps receive `query_id` and can answer via `answerWebAppQuery`. [32] `WebAppInfo.url` must be **HTTPS**; Telegram’s test environment is the only place HTTP links without TLS are explicitly allowed. [32][33] `WebApp.openLink()` opens the external browser, where Telegram `initData`/session exchange is unavailable; since Susanin’s only sign-in is `initData` exchange, the map must stay in a Telegram Mini App launch, not an external browser. [32][README.md]

**WebView and performance.** Telegram Mini Apps render in the client’s WebView (Telegram documents WebView inspection/debugging for iOS/Android/Desktop); on Android Telegram appends device model and performance class (`LOW`/`AVERAGE`/`HIGH`) to the User-Agent and recommends reducing animations/effects on low-performance devices. [32] Both MapLibre and Mapbox GL JS require WebGL; [19][8] Telegram’s docs do not guarantee WebGL on every device, so test the target iOS/Android/desktop Telegram clients and provide a non-map fallback (coordinate/address list) if initialization fails.

**Bundle/perf implications (recommendation):** lazy-load the map module only on `/session:map` so the learner app bundle is unchanged; the map’s JS is large relative to a text study app (MapLibre ~271 KB gzip JS + ~145 KB gzip worker; Mapbox GL JS ~538 KB gzip), and Telegram’s own SDK is ~21 KB gzip. [62][63][65] Use MapLibre’s documented SvelteKit/Vite worker setup and CSP directives (`worker-src 'self'`; `img-src data: blob: 'self'`), create the map client-side only, and avoid calling map initialization on non-map routes. [19]

**Storage limits in Telegram.** `DeviceStorage` is **5 MB per user per bot**; `CloudStorage` holds up to 1,024 items × 4,096 characters; `SecureStorage` holds 10 items. [32] None is suitable for storing tiles; offline/bundle caching of map assets would need browser cache/service-worker behaviour or a self-hosted static file, not Telegram storage.

---

## Offline / self-hosted vs external, and fit for the 1 GB VPS

**What can realistically be self-hosted/offline:**
- **Map display:** MapLibre + self-hosted PMTiles/static vector tiles is the only stack that fits the existing VPS without a new server process: PMTiles is a read-only single file served with HTTP Range requests by any static server (nginx), and the full planet is ~120 GB so a Hong Kong cutout must be extracted off-box. [30][31] Served tiles/JS can be cached by the WebView; bundling the PMTiles file for offline use is technically possible (ODbL attribution applies), though not needed for the admin authoring flow. OpenFreeMap’s public instance already allows small user-initiated offline downloads (≤3,000 tiles/50 MB) if a future field flow needs them. [21][22]
- **Address validation:** the official ALS GeoJSON is downloadable monthly and can be loaded into SQLite/JSON for offline HK address matching (attribution + data.gov.hk terms apply); measure dataset size and build an import/refresh script before committing. [54][55][56]
- **Routing/isochrones/global geocoding:** all open-source options exist (OSRM, Valhalla, GraphHopper, ORS, Nominatim) but are not suitable for this VPS. Nominatim requires **at least 2 GB RAM** and PostgreSQL/PostGIS (full planet recommends 128 GB RAM and 1 TB disk). [26] ORS states a 450 MB PBF (Baden-Württemberg) builds with ~2–4 GB RAM, Germany (~3 GB) ~8 GB, planet bike/pedestrian ~100–105 GB; public API profiles each run on 128 GB machines. [37] OSRM runtime needs RAM roughly equal to output graph size (planet car ~123 GiB; scales with extract). [43] Valhalla serving is lighter (reads tiles from disk), but building tiles is demanding (Belgium example: 16 GB RAM, 20 GB storage) and its default tile cache budget is ~1 GB. [44][46][47] None fits alongside ~400 MB already used and 200–600 MB free. Nominatim’s own docs say the 2 GB minimum is required for installation to succeed. [26]

**Recommended deployment shape:** keep the VPS doing only what it does now (static SvelteKit, Node API, SQLite, bot) and call external APIs server-side on admin actions; add no new daemon. Use a static PMTiles fallback only if independence from public tile hosting is needed. If self-hosted routing becomes a hard requirement, treat it as a separate VM/infrastructure decision (and probably a larger RAM budget) rather than squeezing it into the existing box. [26][37][43][46]

**Caching/storage restrictions that affect offline field use:** OSM public raster tiles forbid bulk/offline prefetch and require local caching ≥7 days; Nominatim forbids systematic/bulk use and autocomplete and requires caching; Mapbox temporary geocoding results cannot be stored (permanent results are paid and map-conjunction-limited); MapTiler allows only temporary end-user caching and prohibits server-side caching/proxying and bulk map exports, but allows search results to be used outside the service; OpenFreeMap permits only small per-download offline use; Google prohibits caching except Service Specific Terms and prohibits non-Google map use. Self-hosted PMTiles/ALS data avoids provider tile/geocoder terms but still requires OSM ODbL and HK Government attribution. [24][25][1][2][11][22][50][54][56]

---

## Recommended architecture (phased) and fallback

**Phase 1 — MVP (display + waypoint authoring, no routing):**
- Add `/session:map` as an admin-only route in the learner Mini App; lazy-import **MapLibre GL JS** and load **OpenFreeMap Liberty/Bright** style (no token; commercial use allowed). Keep the learner app bundle untouched.
- Store waypoints as Tour-scoped admin-only metadata (id, topic/milestone reference, label, lng/lat, source, optional `GeoAddress`, created/updated timestamps); render as GeoJSON points and optional connecting line; allow map-click add/move and numeric coordinate edit.
- Add HK address/building lookup using official CSDI Location Search API / ALS (server-side proxy from the Node API if browser CORS/mixed-content issues arise; convert HK1980 grid x/y to WGS84 for CSDI results). Cache results in Susanin’s own DB only for official HK data (terms permit reuse with attribution; include attribution and disclaimer). Manual map picking remains the fallback.
- Show attribution: OpenFreeMap/OpenMapTiles/OSM on map; HK Government/CSDI/DATA.GOV.HK for ALS results. [21][22][53][54][55][56]

**Phase 2 — Validation (still no route engine):**
- Flag waypoints with missing coordinates, low-confidence address match, 2-D-only address where floor matters, or impossible/ambiguous names; optionally add a lightweight snap/nearest-road check through the routing API when Phase 3 is enabled. [35][55][57]
- Add a “proposed” vs “confirmed” authoring status; require admin confirmation of coordinates after any geocode. [Recommendation]

**Phase 3 — Routing / feasibility (advisory):**
- Add a backend endpoint that calls **ORS Standard** on explicit admin action: `foot-walking` for walking segments; `driving-hgv` with `vehicle_type: bus` and configured height/width/length/weight/axle/hazmat for coach checks; isochrones for reachability. Keep the ORS key server-side and cache only what ORS terms allow; show duration/distance/geometry as advisory with a TD permit/height/weight disclaimer. [34][35][36][59][60][61]
- Alternative if the project standardises on Mapbox: use Mapbox GL JS + Mapbox Directions (`walking`, `driving` with `max_height`/`max_width`/`max_weight`) and Mapbox Isochrone, accepting the Mapbox-map constraint and geocoding storage limits. [2][4][5][7]
- Alternative if MapTiler is preferred: MapTiler Flex ($30/month) gives commercial use, 500k API requests/month, geocoding + Directions truck profile; note no isochrones/matrix yet and direct-request/no-proxy terms. [10][11][15][18]

**Fallback:**
- If OpenFreeMap is unavailable or a stable self-hosted basemap is required: build a Hong Kong PMTiles cutout from Protomaps off-VPS and serve it via nginx with Range requests; switch style URL in config. [30][31]
- If external geocoding/routing fails or budget is $0: map display and manual waypoint editing still work; address lookup can fall back to the downloaded ALS dataset in SQLite; routing/validation is hidden with a clear message rather than self-hosted on the 1 GB VPS. [26][37][43][55]
- Do **not** add Nominatim, ORS, OSRM or Valhalla to the current VPS; if offline routing is later required, make it a separate infrastructure project with a separate RAM/CPU budget. [26][37][43][46]

---

## Open questions / risks

1. **Commercial status of Susanin:** MapTiler Free and GraphHopper hosted Free are non-commercial only; confirm before relying on them. Mapbox/OpenFreeMap/ORS Standard commercial terms should also be reviewed by the project owner. [10][11][39][21][34]
2. **Admin Mini App reality:** the admin app is desktop, but the map lives in the Telegram Mini App; confirm which clients admins actually use (Telegram Desktop vs iOS/Android vs browser) and test WebGL + touch/drag ergonomics there. Telegram docs do not guarantee WebGL everywhere and expose Android performance class for optimisation. [32]
3. **Token/referrer behaviour in Telegram WebView:** test whether Mapbox URL restrictions / MapTiler origin restrictions work inside Telegram’s WebView (Referer/Origin policies, CSP); if not, those providers require a backend-mediated design or should be avoided in favour of keyless tiles. [6][17][32]
4. **HK official API stability/CORS:** CSDI Location Search API has no documented SLA/rate limit (only a warning not to burst) and may change/remove versions without notice; verify CORS, coordinate system conversion (HK1980 → WGS84), and whether ALS/CSDI usage needs explicit attribution wording in the UI. [53][54][56]
5. **HK address coverage:** ALS is not exhaustive, lags new buildings, mostly 2-D, and flat/floor data only for public housing; some rural addresses are unofficial descriptions. Do not treat geocode success as proof of a valid waypoint. [55][57]
6. **Coach feasibility data:** OSM height/weight/length restrictions have variable coverage; HK prohibited zones, permits, temporary notices, coach parking/loading and “no buses or coaches” signs are not guaranteed to be represented. TD sources demonstrate active permit-based exceptions (Luk Keng Road, Huanggang Port). [4][59][60][61]
7. **Storage/licence of geocoded results:** Mapbox temporary results cannot be cached/stored, permanent has no free tier and map-conjunction restriction; MapTiler allows search results outside the service with attribution but no server-side caching/proxying; official HK data allows commercial reuse with attribution/indemnity. Choose the waypoint source with this in mind before writing the persistence model. [1][2][11][54][56]
8. **Offline learner map (future, out of scope):** OSM public tiles forbid offline; MapTiler prohibits bulk/offline map export; Mapbox browser GL JS has no offline allowance; OpenFreeMap allows only small per-download offline use; self-hosted PMTiles or separate infrastructure would be needed. [22][24][1][30]
9. **Cost if learner-facing map later:** Mapbox bills per map load (50k/month free), MapTiler per map session (5k/month free, non-commercial) and OpenFreeMap is free with no SLA; re-check free-tier headroom and commercial terms when scope expands. [1][10][21]

---

## Sources

All URLs verified on 2026-12-28 unless noted; pricing/limits may change.

1. Mapbox pricing — https://www.mapbox.com/pricing
2. Mapbox Geocoding API docs — https://docs.mapbox.com/api/search/geocoding/
3. Mapbox Search Box API docs — https://docs.mapbox.com/api/search/search-box/
4. Mapbox Directions API docs — https://docs.mapbox.com/api/navigation/directions/
5. Mapbox Isochrone API docs — https://docs.mapbox.com/api/navigation/isochrone/
6. Mapbox token management (scopes, URL restrictions) — https://docs.mapbox.com/accounts/guides/tokens/
7. Mapbox attribution guide — https://docs.mapbox.com/help/getting-started/attribution/
8. Mapbox GL JS licence — https://github.com/mapbox/mapbox-gl-js/blob/main/LICENSE.txt
9. Mapbox Terms of Service — https://www.mapbox.com/legal/tos
10. MapTiler cloud pricing — https://www.maptiler.com/cloud/pricing/ (also https://www.maptiler.com/pricing/)
11. MapTiler Cloud Terms and Conditions — https://www.maptiler.com/terms/cloud/
12. MapTiler General Terms and Conditions (attribution) — https://www.maptiler.com/terms/
13. MapTiler JavaScript Module Terms — https://www.maptiler.com/terms/jsmodule/
14. MapTiler Search and Geocoding API — https://docs.maptiler.com/cloud/api/geocoding/
15. MapTiler Directions API — https://docs.maptiler.com/cloud/api/routing/
16. MapTiler SDK JS docs — https://docs.maptiler.com/sdk-js/
17. MapTiler API key guide — https://docs.maptiler.com/guides/developer/credentials/api-key/
18. MapTiler “Routing Now Available!” (2026-12-14) — https://www.maptiler.com/news/2026/12/maptiler-routing-now-available
19. MapLibre GL JS docs — https://maplibre.org/maplibre-gl-js/docs/
20. MapLibre GL JS licence — https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt
21. OpenFreeMap home (free public instance, offline rules, attribution) — https://openfreemap.org/
22. OpenFreeMap Terms of Service — https://openfreemap.org/tos/
23. OpenFreeMap Quick Start — https://openfreemap.org/quick_start/
24. OSMF Tile Usage Policy — https://operations.osmfoundation.org/policies/tiles/
25. Nominatim Usage Policy — https://operations.osmfoundation.org/policies/nominatim/
26. Nominatim Basic Installation (hardware requirements) — https://nominatim.org/release-docs/latest/admin/Installation/
27. OpenStreetMap Copyright and License — https://www.openstreetmap.org/copyright
28. OSMF Attribution Guidelines — https://osmfoundation.org/wiki/Licence/Attribution_Guidelines
29. Open Database License (ODbL) 1.0 — https://opendatacommons.org/licenses/odbl/1-0/
30. Protomaps PMTiles concepts — https://docs.protomaps.com/pmtiles/
31. Protomaps Basemap Downloads — https://docs.protomaps.com/basemaps/downloads
32. Telegram Mini Apps documentation — https://core.telegram.org/bots/webapps
33. Telegram Bot API WebAppInfo — https://core.telegram.org/bots/api/types/webappinfo.md
34. OpenRouteService plans — https://openrouteservice.org/plans/ (HeiGIT account plans: https://account.heigit.org/info/plans)
35. OpenRouteService hosted API restrictions — https://giscience.github.io/openrouteservice/hosted-api-restrictions
36. OpenRouteService routing options (HGV/bus restrictions) — https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/routing-options
37. OpenRouteService system requirements — https://giscience.github.io/openrouteservice/run-instance/system-requirements
38. OpenRouteService run your own instance — https://giscience.github.io/openrouteservice/run-instance/
39. GraphHopper pricing — https://www.graphhopper.com/pricing/
40. GraphHopper open source overview — https://www.graphhopper.com/open-source/
41. GraphHopper routing engine README — https://github.com/graphhopper/graphhopper
42. OSRM demo server policy — https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server
43. OSRM disk and memory requirements — https://github.com/Project-OSRM/osrm-backend/wiki/Disk-and-Memory-Requirements
44. Valhalla documentation home (MIT licence, features) — https://valhalla.github.io/valhalla/
45. Valhalla route API reference (costing models) — https://valhalla.github.io/valhalla/api/route/api-reference/
46. Valhalla AMI documentation (build/serve sizing) — https://aws-market-data-bucket.s3.amazonaws.com/valhalla/Valhalla%20AMI%20Documentation.pdf
47. Valhalla GitHub discussion: memory consumption profile — https://github.com/valhalla/valhalla/discussions/4816
48. Google Geocoding API usage and billing — https://developers.google.com/maps/documentation/geocoding/usage-and-billing
49. Google Maps Platform pricing list — https://developers.google.com/maps/billing-and-pricing/pricing.md.txt
50. Google Maps Platform Terms of Service — https://cloud.google.com/maps-platform/terms
51. Lands Department: cessation of Hong Kong GeoData Store (2023-07-12) — https://www.landsd.gov.hk/en/whats-new/news/mapping/news20230712.html
52. Lands Department: Geospatial Portals / GeoAddress Finder / APIs — https://www.landsd.gov.hk/en/spatial-data/geospatial-infomation-services/geospatial-portals.html
53. CSDI Location Search API — https://portal.csdi.gov.hk/csdi-webpage/apidoc/LocationSearchAPI
54. CSDI Portal Terms and Conditions of Use — https://portal.csdi.gov.hk/csdi-webpage/doc/TNC
55. DATA.GOV.HK Address Lookup Service dataset — https://data.gov.hk/en-data/dataset/hk-dpo-als_01-als
56. DATA.GOV.HK Terms and Conditions — https://data.gov.hk/en/terms-and-conditions
57. Address Lookup Service Data Dictionary (PDF) — https://www.als.gov.hk/docs/Data_Dictionary_for_ALS_EN.pdf
58. Hongkong Post: Correct Address — https://www.hongkongpost.hk/en/about_us/tips/correct_address/index.html
59. Transport Department Road Users’ Code: Restrictions (professional drivers) — https://www.td.gov.hk/en/road_safety/road_users_code/index/chapter_6_for_professional_drivers/restrictions_/index.html
60. Transport Department traffic notice: Huanggang Port prohibited zone >3.4 m (2026-10-09) — https://www.td.gov.hk/en/traffic_notices/index_id_89199.html
61. Transport and Logistics Bureau LegCo reply: Luk Keng Road coach restrictions/permits (2025-09-25) — https://www.tlb.gov.hk/eng/legislative/transport/replies/2025/20250925b.html
62. MapLibre GL JS 6.23.1 distributables (measured) — https://unpkg.com/maplibre-gl@6.23.1/dist/maplibre-gl.mjs (and `maplibre-gl-worker.mjs`, `maplibre-gl.css`)
63. Mapbox GL JS 3.37.1 distributables (measured) — https://unpkg.com/mapbox-gl@3.37.1/dist/mapbox-gl.js (and `mapbox-gl.css`)
64. MapTiler SDK JS 5.1.0 distributable (measured) — https://unpkg.com/@maptiler/sdk@5.1.0/dist/maptiler-sdk.mjs
65. Telegram WebApp JavaScript (measured) — https://telegram.org/js/telegram-web-app.js

**Local repository context consulted:** `CONTEXT.md`, `README.md`, `ENV`, `Procfile`, `.env.example`, `docs/adr/0002-sqlite-single-process.md`, `docs/adr/0004-caddy-systemd-single-origin.md`, `docs/adr/0008-temporary-piku-isusanin.md`. (Parent context: ~400 MB VPS RAM already used, ~200–600 MB free; admin-only map surface at `/session:map`; waypoints Tour-scoped admin-only metadata; learner map out of scope.)
