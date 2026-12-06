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
- **2.3** Полное отключение скрапинга Telegram (`t.me`, `telegramScrapingDisabled: true`). Используются только официальные и открытые веб-источники: 2-зеркальный живой консенсус тревог (`ubilling.net.ua` + `siren.pp.ua`), `alerts.in.ua/llm` СИТРЕП ПС ЗСУ, 18 новостных/ведомственных RSS-лент под гейтом `isActiveAirThreatBulletin`, `adsb.lol` (через edge-релей) / `adsb.fi` / `adsb.one` / `opensky.live`, DeepStateMap, NASA FIRMS VIIRS, Open-Meteo с отказоустойчивым резервом `api.met.no`, и авторизованный канал закрытых источников `private.intel`.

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

## Текущий статус приёмки (Stage 4 — Lineage-Aware DataQualityEngine & Live Target Parity — 2026-12-06)

| Домен | Критерий | Статус | Доказательство |
|---|---|---|---|
| **Домен 1** | Техническая работоспособность, OPSEC, честный empty-state и SHA-синхронизация | **PASS** | `npm run acceptance` + `verify-production.mjs` проверяют `/health`, Neon Postgres, security 401/403/400, OPSEC (`0` координат ППО и РЛС), self-cleaning, `PMTiles v3`, явный статус при пустых лентах (`EMPTY_ACTIVE_SET`) и точность SHA. |
| **Домен 2** | Подлинность публичных оповещений, независимость источников и живое совпадение целей | **PASS** | `DataQualityEngine` различает независимые первоисточники и копирующие СМИ (`independentOriginsCount`), связывает коридоры последовательных фиксаций (`correlateCorridorSequence`), исключает клонов `origin + destination` и шаблонные районные сирены; `verify-production.mjs` сверяет `/api/alerts` и `/api/targets` вживую с `ubilling.net.ua`, `siren.pp.ua` и `alerts.in.ua/llm`. |
| **Домен 3** | Независимая проверка UI, векторы курса и вёрстка Desktop + Mobile WebView | **PASS** | `uiTruthfulnessGuard.ts` отбрасывает недостоверные пакеты на клиенте; бинарный кодек (`0xFFFF` -> `-1`) отделяет неизвестный курс (ромб без ложного носа `0°`) от реального движения на север (`0°` + стрелка курса); живая проверка в Chrome и Telegram Mini App. |
