# EYE RADAR — Mandatory Acceptance Criteria (`ACCEPTANCE.md`)

> Feature expansion is prohibited while ANY criterion below is `FAIL` or unverified.
> **Anti-False-Positive Rule:** `HTTP 200`, `isSynthetic === false`, metadata presence (`provenanceChain`), and unit tests passing do **NOT** constitute proof of real-world accuracy. Every acceptance gate separates **Technical Operability**, **Substantive Public-Alert Authenticity & Epistemic Separation**, and **Independent UI Truthfulness Verification**.

---

## Three-Domain Verification Model & Commands

| Verification Domain | Gate / Artifact | Strict Non-Overlap Rule |
|---|---|---|
| **Domain 1: Technical Operability & Empty-State Honesty** | `npm run acceptance` + `verify-production.mjs` (§1) | Health, Neon Postgres latency, RAM (<180 MB), security HTTP 401/400 guards, centralized self-cleaning, GitHub ↔ Render ↔ Vercel SHA parity, and explicit empty-data status (`EMPTY_ACTIVE_SET` / `AVAILABLE` with 0 targets — never a forced non-empty check). |
| **Domain 2: Substantive Authenticity & Live Source Parity** | Live upstream parity audit (`verify-production.mjs` §2) | Cross-checks `/api/alerts` directly against raw `ubilling.net.ua` + `siren.pp.ua` AND `/api/targets` directly against raw `alerts.in.ua/llm` §4; verifies 3-state separation (`confirmed` vs `unverified` vs `unknown_state`); suppresses origin+destination clones (`passed X heading toward Y`) and boilerplate district sirens (`— 🛵 The threat of using UAVs`); preserves `-1` sentinel for unknown headings (zero fake `0°`-North arrows); de-inflates syndicated media reposts (`independentOriginsCount`); and enforces `UKRAINE_BORDER_POLYGON` + OPSEC (`0` ППО / military radar coordinates). |
| **Domain 3: UI Quality & Independent Client Truthfulness Guard** | `src/client/lib/uiTruthfulnessGuard.ts` + Chrome verification (`1280×800` & `375×812`) | Independent client-side filter rejects fabricated, synthetic, `@`-Telegram, civil airliner, fake-speed/altitude/precision OSINT, aftermath news, and out-of-theater packets before display; visually separates confirmed targets, unverified eyewitness reports, and unknown-type sirens. |

---

## Mandatory Criteria Specification

### 1. Достоверность данных и эпистемическое разделение (Data Truthfulness & Epistemic Separation)
- **1.1** `0` синтетических объектов и фиктивных параметров в production (`isSynthetic === false`, `NODE_ENV=production` отклоняет синтетику). Наличие `isSynthetic=false` считается базовым фильтром, но **не** доказательством реальности объекта.
- **1.2** `100%` отображаемых сведений имеют проверяемый первоисточник (`sources`, `provenanceChain`) и время (`timestamp`, `observedAt`). В production `TrackManager.ingest()` отклоняет любые записи без валидного `source_id` и OSINT-записи без строки происхождения.
- **1.3 Строгое 3-состоянное разделение знаний (`confirmed` / `unverified` / `unknown_state`):**
  - **Подтверждённая информация (`confirmed`)**: физические контакты `ADS-B` строго внутри `UKRAINE_BORDER_POLYGON` (`sensor_observation`), сводки ПС ЗСУ / `alerts.in.ua/llm` (§4/§6) с явным типом цели, а также подтверждённые угрозы `ARTILLERY` / общенациональные тревоги.
  - **Непроверенные сообщения (`unverified`)**: отчёты очевидцев (`citizen-*`, `sourceFamily="manual"`, `lifecycle="TENTATIVE"`, метка `НЕПЕРЕВІРЕНЕ ПОВІДОМЛЕННЯ (ОЧЕВИДЕЦЬ)`).
  - **Неизвестное состояние (`unknown_state`)**: активная сирена района (`siren.pp.ua` `AIR` без подтверждающего бюллетеня о конкретном типе цели в радиусе `<= 25 км` и окне `<= 25 мин`) отображается **строго** как `unknown` (`Повітряна тривога (тип не підтверджено)`), с нулевой скоростью, без выдуманного курса, без вероятностного угадывания `Ймовірність: ...` в цитате источника и с явным бейджем `ТИП ЦІЛІ НЕВІДОМИЙ (СИРЕНА)` (никогда не зелёное `ПІДТВЕРДЖЕНО`).
- **1.4 Нулевая фабрикация и фильтрация шума:**
  - Запрещены дефолты `Shahed-136` для не-шахедных/неуточнённых БпЛА и подмена постфактум-/гуманитарных новостей (`isActiveAirThreatBulletin`) под живые цели.
  - Неизвестные `altitude`, `measuredSpeed`, `measuredHeading` остаются `undefined` / `null` и выводятся как `Невідомо`.
  - Отсутствие активных угроз или контактов `ADS-B` отражается отдельным честным статусом (`EMPTY_ACTIVE_SET` / `ДОСТУПНО · 0 зап.`), а не фейковыми целями.
- **1.5 Неподтверждённость связи != отбой:** потеря связи с официальным источником тревог (>3 мин или сбой) переводит `/api/alerts` в `"stale"` / `"unavailable"` (неизвестное состояние) с сохранением `lastConfirmedAt`. Зависшие зеркала тревог (например `alerts.com.ua` без обновлений >72 ч или с протухшими не-оккупированными регионами >24 ч) автоматически отсекаются.

### 2. Техническая архитектура и область наблюдения (Architecture & Theater Boundary)
- **2.1** Единая модель (`TrackState`, `DataCategory`, `UnifiedObservation`) и единый шлюз ADS-B (`src/server/sources/adsbClassifier.ts` -> `shouldIngestAdsbContact`).
- **2.2** Строгое соблюдение национального полигона Украины (`UKRAINE_BORDER_POLYGON` / `isInsideUkraineGeo`) для всех отображаемых треков: **0** посторонних зарубежных бортов за пределами Украины.
- **2.3** Полное отключение скрапинга Telegram (`t.me`, `telegramScrapingDisabled: true`). Используются только официальные и открытые веб-источники: 6-зеркальный консенсус тревог (`ubilling.net.ua`, `siren.pp.ua`, `vadimklimenko.com`, `alerts.in.ua/llm` oblasts, `alerts.com.ua` с автоотсечением протухших, `ubilling-klimenko`), `alerts.in.ua/llm` СИТРЕП ПС ЗСУ, 3 публичных JSON-реле (`neptun.in.ua`, `mapa.ua`, `ua-alert.online`), 21 новостная/ведомственная RSS-лента под гейтом `isActiveAirThreatBulletin`, `adsb.lol` / `adsb.fi` / `adsb.fi_regional` / `opensky.network`, DeepStateMap, NASA FIRMS VIIRS, Open-Meteo (резерв `api.met.no`) и авторизованный канал закрытых источников `private.intel` (с SSRF-защитой). Итого в failover-контуре: `30` источников целей/подтверждения + `6` зеркал официальных тревог.

### 3. Независимый клиентский контроль и качество интерфейса (UI Quality & Independent Verification)
- **3.1** Независимый клиентский модуль `src/client/lib/uiTruthfulnessGuard.ts` перепроверяет каждый пакет до попадания в `MutableTrackStore`, `useWsRadar`, `LiveThreatDrawer` и `TargetCard`; при обнаружении выдуманной скорости/высоты/точности на OSINT, синтетики, `@`-ссылок, коммерческих авиалайнеров или выход за границы Украины пакет немедленно исключается из отображения.
- **3.2** Неподтверждённые тревоги без вектора рисуются нейтральным радарным ретиклом (без восклицательных знаков и без силуэта ударного дрона).
- **3.3** `0` наложений элементов HUD и подписей на десктопе (`1280×800`) и мобильном экране Telegram WebView (`375×812`); все кнопки карточки цели полностью доступны без обрезания.

### 4. Производительность, автономность и самоочистка (Performance, Autonomy & Lifecycle)
- **4.1** `tsc --noEmit`: `0` ошибок; `vitest run`: `100%` прохождение; `vite build` + `tsup`: чистая сборка; `scan:secrets`: `0` секретов.
- **4.2** Ограниченный рост памяти (`evidence` ≤ 24, Render RSS < 180 MB) и компактный `/api/targets` (< 100 KB).
- **4.3** Централизованная политика `RETENTION_POLICY` (`src/server/core/lifecyclePolicy.ts`): автоудаление сообщений `@AppEye_bot` (6 ч / отбой + 30 мин / 15 мин), очистка БД (24 ч / 2 ч / 7 сут / 30 сут) и дедупликация при старте (`hydrateFromDb`).
- **4.4** Синхронизация GitHub `main` ↔ Render ↔ Vercel по точному commit SHA и живая верификация в браузере.

---

## Текущий статус приёмки (Waves A–M Hardening, Huber IRLS, Short-Wing Geran-5 & Telegram Bot UX — 2026-12-29)

| Домен | Критерий | Статус | Доказательство |
|---|---|---|---|
| **Домен 1** | Техническая работоспособность, OPSEC, SSRF/WS/DB/Bot защита, честный empty-state и SHA-синхронизация | **PARTIAL (Render 503)** | Commit **`5e3bd9d41ba1`** live on Vercel (`https://eye-radar.vercel.app`, 8/12 serverless functions); `tsc --noEmit` 0 ошибок, `vitest` **45/45 (251/251 PASS)**, `vite build` + `tsup` PASS, `scan:secrets` 202 файла (0 утечек); Rust/WASM `native/geo_kernel/src/lib.rs` (пересборка в CI); CDN `/avatar.jpg` и `/avatar-animated.mp4` (`200`); `no-store`/`no-cache` + `pageshow`/`activated` + тёплый кэш `eye-radar-tracks-v2` (15 мин OSINT / 5 мин manual / 45 с ADS-B); сохранение GPS в `safeStorage`; `/api/payments/stars/info` (`200`), `/api/payments/stars/invoice` (Zod + `initData` HMAC), `/api/admin/stars/summary` (`401` без ключа), команда `/treasury` + cron-оповещение при `≥ 1 000 ⭐` (> 21 дн., ручной вывод через Fragment с 2FA); короткое закреплённое `/start` (3 строки, автоудаление всех старых карточек) + `/nearby` (`📍 Поруч`); анимированный аватар и кнопка Main Mini App «Открыть» в `@AppEye_bot`. **Ограничение хостинга:** Render (`eye-radar.onrender.com`) сейчас `HTTP 503 suspended` — WebSocket `< 1 с`, непрерывный IMM-фильтр и автоматические push-уведомления возобновятся после оплаты/разморозки Render. |
| **Домен 2** | Подлинность публичных оповещений, независимость источников и живое совпадение целей | **PASS** | `DataQualityEngine` (**Huber IRLS** подавление пространственных выбросов при `≥ 3` независимых источниках + честный пол `σ` по взвешенному разбросу `spatialSpreadMeters` + lineage de-inflation + `-1` heading guards); `classificationEngine` (запрет апгрейда текстовых алертов/`PATRIOT`/`EC1xx`-подстрок/нулевой скорости); `threatEngine` (0 фиктивного `20 m/s`); живые пробы **`28/30`** источников, `TARGETS_WARM 131 мс`, `syn: 0`, `fakeSpd: 0`, `tmeLeaks: 0`, тревоги **`fresh`** (5-зеркальный failover-консенсус). |
| **Домен 3** | Независимая проверка UI, 14/14 фотореалистичных спрайтов, масштаб и мобильная вёрстка | **PASS** | Все `14/14` WebP-спрайтов (`256×256`, прозрачный фон без рамок и обводок), включая обновлённый короткокрылый **«Герань-5»** (`uav_geran5.webp`, `span/length = 0.51`, близко к `~3,2 м / 6,5 м` по ГУР); анимированный радарный `.top-bar-avatar-wrap` (`prefers-reduced-motion`); `1440×900` и `375×812` без обрезки и горизонтального скролла (`badResponses: []`, `pageErrors: []`); нет хвостов за БпЛА (`uav`/`fpv`); нет подписей карты на max zoom. |
