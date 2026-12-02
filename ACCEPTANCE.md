# EYE RADAR — Mandatory Acceptance Criteria (`ACCEPTANCE.md`)

> Feature expansion is prohibited while ANY criterion below is `FAIL` or unverified.
> An unverified criterion is treated as `FAIL`.

---

## Automated Verification Commands

| Gate | Command | Scope |
|---|---|---|
| Local Pre-Deploy Acceptance | `npm run acceptance` | TypeScript (`tsc --noEmit`), full Vitest suite incl. `src/test/acceptance.test.ts`, Vite client + tsup server build |
| Live Production Verification | `npm run verify:prod` | Live Render (`/health`, `/api/targets`, `/api/osint/feed`, `/api/eo/change-detection`, 404 check) + Vercel (`/app`, `/api/targets`, `/api/osint/feed`) |
| Autonomous CI & Keepalive | `.github/workflows/ci-keepalive.yml` | Runs `npm run acceptance` on every push to `main` and pings live health every 10 minutes |

---

## Mandatory Criteria Specification

### 1. Достоверность данных (Data Truthfulness)
- **1.1** `0` синтетических объектов и фиктивных параметров в production (`isSynthetic === false`, synthetic observations rejected when `NODE_ENV=production`).
- **1.2** `100%` отображаемых сведений имеют источник (`sources` / `callsign` / `provenanceChain`) и время получения (`timestamp` / `observedAt`).
- **1.3** Неизвестные характеристики (`altitude`, `measuredSpeed`, `measuredHeading` для текстовых OSINT-сообщений) остаются `undefined` / `null` в данных и отображаются как `Невідомо` в UI. Запрещены шаблонные аэродромы, выдуманные военные подразделения и навязанные модели (`БпЛА` не апгрейдится в `Shahed-136` без указания в тексте).
- **1.4** Официальные тревоги (`official_alert` / `/api/alerts`), текстовые сообщения (`osint_message` / `/api/osint/feed` & `dataCategory="osint_message"`) и фактические наблюдения сенсоров (`sensor_observation` / ADS-B & FIRMS) строго разделены в модели данных, API и UI.
- **1.5** Устаревшая информация не отображается как актуальная (отброс наблюдений старше 25 с, очистка треков через 45 с без обновления, истечение бюллетеней по `maxAgeMs`, отказ от восстановления протухших/деградированных чекпоинтов). Для официальных тревог (`official_alert`): потеря связи с источником (>3 мин или недоступность) переводит статус в `"stale"` / `"unavailable"` (неизвестное состояние, **никогда не отбой**) с сохранением последнего подтверждённого состояния и времени подтверждения (`lastConfirmedAt`).

### 2. Архитектура (Architecture)
- **2.1** Единая модель данных (`TrackState` + `DataCategory`, `UnifiedObservation`) и единый источник истины для ADS-B классификации (`src/server/sources/adsbClassifier.ts`).
- **2.2** Отсутствие дублирующих маршрутов (`/api/targets` ровно один), дублирующих опросов одних и тех же ADS-B URL и неиспользуемых мёртвых модулей.
- **2.3** Чёткое распределение ответственности между `sources`, `ingest`, `core`, `db`, `bot`, `client`.
- **2.4** Сохранение работоспособности существующих интеграций (Neon PostgreSQL, Render, Vercel, `@AppEye_bot`, `alerts.in.ua`, не-Telegram ведомственные/государственные сводки, 4 военных ADS-B агрегатора строго в границах Украины, NASA FIRMS, Open-Meteo). Скрапинг Telegram-каналов и чатов (`t.me`) полностью отключён (`telegramScrapingDisabled: true`).

### 3. Интерфейс (Interface)
- **3.1** Единый профессиональный минималистичный визуальный стиль без декоративного мусора и выдуманных ТТХ.
- **3.2** Отсутствие наложений подписей, кнопок и шкалы карты (`◎ МОЯ ЛОКАЦІЯ`, `100 km`, `LiveThreatDrawer`, таймлайн, вкладки меню).
- **3.3** Корректное отображение на десктопе (`1280×800`) и мобильном экране (`375×812` Telegram Mini App).
- **3.4** Все видимые элементы управления функциональны.
- **3.5** Дополнительная техническая диагностика (`TrackInspectorModal` / Provenance) раскрывается по запросу.

### 4. Производительность (Performance & Cleanliness)
- **4.1** `0` ошибок TypeScript (`tsc --noEmit`), сборки (`vite build` + `tsup`) и консоли браузера.
- **4.2** `100%` обязательных тестов проходят (`vitest run`).
- **4.3** Отсутствие утечек памяти (ограниченные дедуплицированные массивы `evidence` ≤ 24, стабильный RSS < 150 MB) и `0` зависших фоновых процессов.
- **4.4** Компактный сетевой трафик (`/api/targets` < 100 KB, gzip client bundle < 70 KB).

### 5. Автономность (Autonomy & Resiliency)
- **5.1** Автоматическое восстановление после сбоев и перезапусков (`radar_checkpoints` + `osint_bulletins` hydration из Neon Postgres).
- **5.2** Корректная обработка недоступности источников и отсутствия данных (0 падений, 0 подмены фейками).
- **5.3** Централизованная политика жизненного цикла и самоочистки (`src/server/core/lifecyclePolicy.ts`, `RETENTION_POLICY`):
  - **Telegram-бот:** обычные уведомления — 6 ч; активные гражданские предупреждения (`active_warning`) — сохраняются до официального отбоя и удаляются через **30 минут** после отбоя; временные служебные ответы (`ephemeral`) — 15 мин; главное меню (`main_menu`) — сохраняется постоянно; повторяющиеся уведомления обновляют существующее сообщение на месте (`editMessageText` по `dedupKey`).
  - **База данных (Neon Postgres) и диск:** временные технические записи (`osint_bulletins`, `radar_events`, завершённые задачи очереди удаления) — до 24 ч; снимки треков (`track_history_snapshots`) — до 2 ч; диагностические журналы (`diagnostic_logs`, `worker_watchdog`) — до 7 суток; обезличенная история официальных тревог (`official_alert_history`, `/api/alerts/history`) — до 30 суток; неактивные подписки — 30 суток (координаты округлены до 3 знаков `~110 м`); автоматическая очистка лишних чекпоинтов и `.tmp` файлов каждые 5 минут.
- **5.4** Проверенный механизм резервирования и отката (аддитивные DDL миграции, атомарные чекпоинты, регламент отката в `AGENTS.md`).
- **5.5** Реальный мониторинг состояния сервисов (`/health`, `worker_watchdog`, живая телеметрия БД и каналов в UI `Інтел`).

### 6. Синхронизация (Synchronization)
- **6.1** GitHub `main`, рабочий код, Render и Vercel production согласованы по одному релизу.
- **6.2** `AGENTS.md` и `PROJECT_STATE.md` полностью соответствуют фактической реализации.
- **6.3** Единый регламент изменений для Codex и Antigravity (`AGENTS.md`).
- **6.4** Автоматические проверки перед публикацией (`npm run acceptance` в `.github/workflows/ci-keepalive.yml`).

### 7. Финальная приёмка (Stage 2 — End-to-End Resilience, Data Quality Engine & Private Intel Connector — 2026-12-02)

| # | Критерий | Статус | Проверяемое доказательство (Evidence) |
|---|---|---|---|
| 1 | **Достоверность данных и оценка качества** | **PASS** | `dataQualityEngine.ts` вычисляет 4-мерный индекс качества `Q(R, F, C, P)`, выполняет Jaccard + пространственную дедупликацию и разрешение противоречий (отбой подавляет устаревшие угрозы, конфликт классов штрафуется энтропией Шеннона). Неподтверждённые районные сирены честно помечаются `unknown` (`Повітряна тривога (тип не підтверджено)`), без подмены фактов гипотезами и без устаревших `Shahed-136`. |
| 2 | **Изоляция отказов и многоисточниковая синхронизация** | **PASS** | `resilientPoller.ts` обеспечивает изоляцию поллеров, ограниченные повторы, Circuit Breaker (`CLOSED/OPEN/HALF_OPEN`) и быстрое восстановление (`deepstate.frontline` 15 с вместо 10 мин). 3-зеркальный параллельный консенсус тревог (`consensus(ubilling+alerts.com.ua+siren.pp.ua)`), 19/19 публичных источников HTTP 200, региональный резерв `adsb.lol` при 429, параллельный авторизованный канал закрытых источников `private.intel` (`PRIVATE_INTEL_FEEDS` + `POST /api/ingest/private-intel` с Bearer + HMAC-SHA256) и единый `syncState` для Web/Mini App/Telegram-бота. |
| 3 | **Интерфейс (Desktop + Mobile + z19 Картография)** | **PASS** | Гибридная картография `z0–z19` (`Esri World Imagery` + `OpenFreeMap` GPU vector roads/buildings/house-numbers/Ukrainian `name:uk` labels + локальный `PMTiles v3`), адаптивный DPR/кэш для слабых смартфонов (`computeAdaptiveMapConfig`), живая проверка `https://eye-radar.vercel.app/app` при `1280×800` (вкл. зум `z17–z18`) и `375×812` Mobile WebView (`0` ошибок консоли и HTTP `>=400`, ровно `1` запрос `/api/briefing`). |
| 4 | **Производительность и автотесты** | **PASS** | `npm run acceptance`: `0` секретов, `tsc --noEmit` — `0` ошибок, **36 тестовых файлов / 159 тестов PASS**, быстрый неблокирующий `/health`, Render RAM ~86–96 MB. |
| 5 | **Автономность и самоочистка** | **PASS** | Единая политика `RETENTION_POLICY`, гидратация очереди Neon Postgres при рестарте, обработка Telegram `429 retry_after` без сжигания лимита повторов, SQL-дедупликация `osint_bulletins` и очистка кэшей памяти (`sweeps=1` сразу на старте, очищено `88` дублей/просроченных записей), автоудаление `@AppEye_bot` через Render 5 с тик + Vercel cron + 5-мин keepalive. |
| 6 | **Синхронизация и приёмка** | **PASS** | `npm run verify:prod` (**27/27 PASS, 0 FAIL**), 100% совпадение SHA между GitHub `main`, Render и Vercel + живая браузерная верификация. |
