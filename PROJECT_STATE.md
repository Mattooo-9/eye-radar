# Eye Radar — Project State & Architectural Baseline

**Status:** Hardened Production Baseline (3-Domain Truthfulness Audit Applied)  
**Production Topology:**
- **Frontend / Mini App / Proxies / Cron (Vercel):** `https://eye-radar.vercel.app`
- **Backend / Streaming / Fusion Worker (Render):** `https://eye-radar.onrender.com` (24/7 worker + `wss://eye-radar.onrender.com/ws`)
- **Database (Neon PostgreSQL):** Checkpoints (`radar_checkpoints`), filtered persistent OSINT bulletins (`osint_bulletins`, 24 h retention), historical track snapshots (`track_history_snapshots`, 2 h retention), anonymized official civil alert history (`official_alert_history`, 30 d retention), diagnostic logs (`diagnostic_logs`, 7 d retention), privacy-minimized user preferences (`user_preferences`, 30 d cleanup), unified Telegram message lifecycle queue (`bot_message_deletion_queue`), and watchdog (`worker_watchdog`, `worker_locks`).
- **Telegram Bot (`@AppEye_bot`):** Permanent `main_menu`, `active_warning` held until official all-clear and deleted 30 min post-clear, `standard` (6 h TTL), `ephemeral` (15 min TTL), `429 retry_after` aware retry queue, and in-place `editMessageText` deduplication via `dedupKey`.
- **Cartographic Basemap (Protomaps / PMTiles v3 + OpenFreeMap + Esri):** Adaptive tile budget (`computeAdaptiveMapConfig`), `Esri World Imagery` (`z0–z19`) + `OpenFreeMap` vector overlays (`z5–z14` roads/buildings/house numbers/`name:uk` labels) + self-hosted `public/tiles/ukraine-overview.pmtiles` (`HTTP 206` Range).
- **Autonomous CI, Deploy Sync & Keepalive:** `.github/workflows/ci-keepalive.yml` runs `npm run acceptance` on push/PR, deploys Vercel with `VITE_RELEASE_SHA`, waits for Render rollout, and executes 3-domain verification (`scripts/verify-production.mjs`).

## Three-State Epistemic & Source Architecture

1. **`official_alert` (`/api/alerts`)** — Live 2-mirror consensus (`ubilling.net.ua` + `siren.pp.ua`, with freshness-gated `alerts.com.ua` only if both live mirrors fail). Unreachable upstream NEVER produces a false all-clear (`status: "stale" | "unavailable"` with preserved `lastConfirmedAt`). Chronic standing occupied alerts (`>30 d`) do not spam `official_alert_history`.
2. **`osint_message` (`/api/osint/feed` & `/api/targets` where `dataCategory="osint_message"`)** — Separated strictly between:
   - **Confirmed Air-Threat Dispatches (`epistemicState="confirmed"`)**: Real-time `alerts.in.ua/llm` §4 (`THREAT ACTIVITY`) / §6 (`Повітряні сили ЗСУ`) weapon detections (`Реактивний БпЛА`, `Ударний БпЛА`, `Розвідувальний БпЛА`, `КАБ / УМПК`, `Ракетна загроза`), `ARTILLERY` threats, or actively corroborated RSS headlines passing `isActiveAirThreatBulletin()` within `<= 25 km` / `<= 25 min` (zero aftermath/Red Cross/diplomatic articles).
   - **Unknown-Type District Sirens (`epistemicState="unknown_state"`)**: Uncorroborated `AIR` sirens remain `type: "unknown"` (`Повітряна тривога (тип не підтверджено)`), `speed: 0`, `heading: undefined`, without `Shahed-136` fallbacks or speculative Bayesian probabilities, badged `ТИП ЦІЛІ НЕВІДОМИЙ (СИРЕНА)` in UI.
   - **Zero Telegram Scraping (`t.me`):** Completely disconnected (`telegramScrapingDisabled: true`); legacy `@` / polluted Neon rows purged on boot in `hydrateFromDb()`.
3. **`unverified_report` (`citizen-*`, `epistemicState="unverified"`)** — Eyewitness `/api/report` and Telegram `/report` records (`lifecycle="TENTATIVE"`, `confidence <= 0.45`, badged `НЕПЕРЕВІРЕНЕ ПОВІДОМЛЕННЯ (ОЧЕВИДЕЦЬ)`).
4. **`sensor_observation` (`/api/targets` where `dataCategory="sensor_observation"`)** — Direct physical military ADS-B/MLAT transponders (`adsb.lol` via edge-cached relay + `adsb.fi` + `adsb.one` + optional `opensky.live`) filtered strictly inside `UKRAINE_BORDER_POLYGON` (`shouldIngestAdsbContact`), plus NASA FIRMS VIIRS thermal hotspots and `Open-Meteo` / `MET Norway` wind grid (`api.met.no` automatic failover on HTTP 429).
5. **Independent Client UI Truthfulness Guard (`src/client/lib/uiTruthfulnessGuard.ts`)** — Independently audits every packet in `trackStore`, `useWsRadar`, `LiveThreatDrawer`, and `TargetCard`, rejecting fabricated text kinematics, sub-2.5km OSINT precision, synthetic markers, `@`-handles, civil airliners, aftermath news, and out-of-theater points before UI rendering.

## Security, Validation & Governance
- **Schema & Input Guards:** Unified Zod validation (`src/server/validation/schemas.ts`), `64 KB` body ceiling, `401` on admin/ingest endpoints without `INGEST_API_KEY` / `ADMIN_API_KEY`, `400` out-of-Ukraine rejection on `/api/report`, and HMAC-SHA256 support on `private.intel`.
- **Observability & Lifecycle:** Pino JSON logging, `TechnicalFailureMonitor` (`/health`), `LifecycleCleanupService` (`RETENTION_POLICY`).
- **Agent Protocol:** [`AGENTS.md`](./AGENTS.md)
- **Three-Domain Acceptance Criteria:** [`ACCEPTANCE.md`](./ACCEPTANCE.md)
- **Local Pre-Deploy Gate:** `npm run acceptance` (`scan:secrets` + `tsc --noEmit` + Vitest 36 suites + Vite/tsup builds)
- **Live 3-Domain Production Gate:** `npm run verify:prod` (`scripts/verify-production.mjs`)
