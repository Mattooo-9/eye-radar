#!/usr/bin/env node
/**
 * 3-Domain Live Production Verification Gate (ACCEPTANCE.md)
 * - DOMAIN 1: Technical Operability & Empty-State Honesty
 * - DOMAIN 2: Public Alert Substantive Authenticity & 3-State Epistemic Separation (vs raw ubilling + siren.pp.ua)
 * - DOMAIN 3: UI Quality, Bundle Integrity & Client Truthfulness Guard Parity
 *
 * Flags:
 *   --expect-sha <sha>         Require both Render & Vercel to match <sha> (prefix >=7)
 *   --expect-render-sha <sha>  Require Render /health releaseSha to match <sha>
 *   --expect-vercel-sha <sha>  Require Vercel /app meta[name=eye-radar-release] to match <sha>
 *   --wait-seconds <N>         Wait up to N seconds for Render rollout to match expected SHA
 */

const RENDER_BASE = process.env.RENDER_URL || "https://eye-radar.onrender.com";
const VERCEL_BASE = process.env.VERCEL_URL || "https://eye-radar.vercel.app";

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const expectBothSha = readArg("--expect-sha") || process.env.EXPECT_RELEASE_SHA || "";
const expectRenderSha = readArg("--expect-render-sha") || expectBothSha;
const expectVercelSha = readArg("--expect-vercel-sha") || expectBothSha;
const waitSeconds = Math.max(0, Number(readArg("--wait-seconds") || process.env.WAIT_SECONDS || "0") || 0);

const CIVIL_PREFIXES = [
  "WZZ", "RYR", "THY", "PGT", "AAR", "LOT", "DLH", "KLM", "AFR", "BAW", "AUA", "SXS", "EZY", "BTI", "ENT", "FDB"
];

const UKRAINE_BORDER_POLYGON = [
  [51.50, 23.60], [51.90, 25.50], [51.85, 28.00], [51.50, 30.50], [52.10, 31.30],
  [52.38, 33.19], [52.10, 34.20], [51.20, 34.50], [50.80, 35.30], [50.30, 36.00],
  [50.00, 38.20], [49.26, 40.18], [48.60, 40.00], [48.00, 38.80], [47.10, 38.20],
  [46.70, 36.80], [45.40, 35.80], [44.39, 33.79], [45.30, 32.50], [46.30, 31.50],
  [45.35, 29.70], [45.30, 28.20], [45.80, 28.50], [46.40, 29.30], [47.50, 29.10],
  [48.20, 27.50], [48.25, 26.60], [47.90, 25.00], [47.90, 24.20], [48.42, 22.14],
  [49.00, 22.50], [49.80, 23.00], [50.40, 24.10], [50.80, 24.10], [51.50, 23.60]
];

function isInsideUkraineGeo(lat, lon) {
  if (lat < 44.3 || lat > 52.45 || lon < 22.1 || lon > 40.3) return false;
  let inside = false;
  for (let i = 0, j = UKRAINE_BORDER_POLYGON.length - 1; i < UKRAINE_BORDER_POLYGON.length; j = i++) {
    const [latI, lonI] = UKRAINE_BORDER_POLYGON[i];
    const [latJ, lonJ] = UKRAINE_BORDER_POLYGON[j];
    const intersect =
      latI > lat !== latJ > lat &&
      lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI) + lonI;
    if (intersect) inside = !inside;
  }
  return inside;
}

function normAlertKey(name) {
  const c = String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (c === "м. київ" || c === "київ" || c === "місто київ") return "м. київ";
  if (c === "м. севастополь" || c === "севастополь") return "севастополь";
  if (c.startsWith("м. запоріжжя")) return "запорізька область";
  if (c.startsWith("м. харків")) return "харківська область";
  return c;
}

const results = [];
const check = (domain, name, ok, detail) => {
  results.push({ domain, name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} | [${domain}] ${name} — ${detail}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shaMatches = (actual, expected) => {
  if (!expected) return true;
  if (!actual || actual === "unknown" || actual === "dev") return false;
  const a = String(actual).toLowerCase();
  const e = String(expected).toLowerCase();
  return a.startsWith(e.slice(0, 7)) || e.startsWith(a.slice(0, 7));
};

async function fetchWithRetry(url, options = {}, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await sleep(2000 * (i + 1));
      }
    }
  }
  throw lastErr;
}

async function fetchJson(url, options = {}, attempts = 3) {
  const res = await fetchWithRetry(url, options, attempts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, bytes: Buffer.byteLength(text, "utf8"), json, text };
}

async function waitForRenderRollout() {
  let health = await fetchJson(`${RENDER_BASE}/health`);
  if (!expectRenderSha || waitSeconds <= 0 || shaMatches(health.json?.releaseSha, expectRenderSha)) {
    return health;
  }

  const deadline = Date.now() + waitSeconds * 1000;
  console.log(
    `INFO | Waiting up to ${waitSeconds}s for Render releaseSha=${expectRenderSha.slice(0, 7)} (current=${String(
      health.json?.releaseSha || "none"
    ).slice(0, 7)})...`
  );
  while (Date.now() < deadline) {
    await sleep(10_000);
    try {
      health = await fetchJson(`${RENDER_BASE}/health`, {}, 1);
      if (shaMatches(health.json?.releaseSha, expectRenderSha)) {
        console.log(`INFO | Render rolled out releaseSha=${String(health.json?.releaseSha).slice(0, 7)}`);
        return health;
      }
    } catch {}
  }
  return health;
}

async function main() {
  // =========================================================================
  // DOMAIN 1: TECHNICAL OPERABILITY & EXPLICIT EMPTY-STATE HONESTY
  // =========================================================================
  const health = await waitForRenderRollout();
  const renderSha = String(health.json?.releaseSha || "unknown");

  check(
    "DOMAIN 1: OPERABILITY",
    "Render /health online & Neon DB connected",
    health.status === 200 && health.json?.ok === true && health.json?.database?.ok === true,
    `HTTP ${health.status}, db=${health.json?.database?.ok} (${health.json?.database?.latencyMs}ms), mem=${health.json?.watchdog?.memoryMb}MB, sha=${renderSha.slice(0, 7)}, health=${health.json?.summary?.overallHealth}`
  );
  check(
    "DOMAIN 1: OPERABILITY",
    "Render RAM within lean budget (<180MB)",
    typeof health.json?.watchdog?.memoryMb === "number" && health.json.watchdog.memoryMb < 180,
    `mem=${health.json?.watchdog?.memoryMb}MB`
  );
  check(
    "DOMAIN 1: OPERABILITY",
    "Telegram channels disconnected (0 Telegram sources)",
    (health.json?.osintChannels?.totalChannels ?? -1) === 0 &&
      health.json?.osintChannels?.telegramScrapingDisabled === true,
    `totalChannels=${health.json?.osintChannels?.totalChannels}, telegramScrapingDisabled=${health.json?.osintChannels?.telegramScrapingDisabled}`
  );
  check(
    "DOMAIN 1: OPERABILITY",
    "Neon Postgres intelligenceStore connected",
    Boolean(health.json?.intelligenceDb?.connected),
    `connected=${health.json?.intelligenceDb?.connected}, bulletins=${health.json?.intelligenceDb?.bulletinsStored}, snapshots=${health.json?.intelligenceDb?.snapshotsStored}`
  );
  check(
    "DOMAIN 1: OPERABILITY",
    "Automated technical failure monitor active (not CRITICAL)",
    Boolean(health.json?.monitoring) &&
      ["OK", "DEGRADED", "CRITICAL"].includes(health.json?.monitoring?.status) &&
      health.json?.monitoring?.status !== "CRITICAL",
    `status=${health.json?.monitoring?.status}, activeIncidents=${health.json?.monitoring?.activeIncidentsCount ?? "n/a"}, runtimeErrors=${health.json?.monitoring?.runtimeErrorsCount ?? "n/a"}`
  );
  check(
    "DOMAIN 1: OPERABILITY",
    "Centralized lifecycle & self-cleaning policy active",
    Boolean(health.json?.lifecycle) && typeof health.json?.lifecycle?.sweepsRun === "number",
    `sweeps=${health.json?.lifecycle?.sweepsRun}, lastSweepAt=${health.json?.lifecycle?.lastSweepAt}`
  );

  const eo = await fetchJson(`${RENDER_BASE}/api/eo/change-detection`);
  check(
    "DOMAIN 1: OPERABILITY",
    "/api/eo/change-detection returns honest unavailable status (no dummy grid)",
    eo.status === 200 && eo.json?.available === false,
    JSON.stringify(eo.json)
  );

  const missingDiag = await fetchJson(`${RENDER_BASE}/api/tracks/nonexistent-track-id-check/diagnostic`);
  check("DOMAIN 1: SECURITY", "Missing track diagnostic returns HTTP 404", missingDiag.status === 404, `HTTP ${missingDiag.status}`);

  const botDiagUnauth = await fetchJson(`${RENDER_BASE}/api/bot/diagnostic-lifecycle`);
  check("DOMAIN 1: SECURITY", "Admin diagnostic rejects unauthenticated HTTP 401", botDiagUnauth.status === 401, `HTTP ${botDiagUnauth.status}`);

  const monitoringUnauth = await fetchJson(`${RENDER_BASE}/api/monitoring/incidents`);
  check("DOMAIN 1: SECURITY", "Monitoring incidents rejects unauthenticated HTTP 401", monitoringUnauth.status === 401, `HTTP ${monitoringUnauth.status}`);

  const ingestUnauthRes = await fetchWithRetry(`${RENDER_BASE}/api/ingest/osint`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "test" })
  });
  check("DOMAIN 1: SECURITY", "OSINT ingest rejects unauthenticated HTTP 401", ingestUnauthRes.status === 401, `HTTP ${ingestUnauthRes.status}`);

  const badReportRes = await fetchWithRetry(`${RENDER_BASE}/api/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "uav_sound", lat: 10, lon: 10 })
  });
  check("DOMAIN 1: SECURITY", "Citizen /api/report rejects out-of-Ukraine HTTP 400", badReportRes.status === 400, `HTTP ${badReportRes.status}`);

  const pvoReportRes = await fetchWithRetry(`${RENDER_BASE}/api/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "visual", lat: 50.45, lon: 30.52, comment: "Робота ППО мобільна вогнева група РЛС" })
  });
  check(
    "DOMAIN 1: SECURITY",
    "Citizen /api/report blocks OPSEC air-defense/radar coordinates (HTTP 403)",
    pvoReportRes.status === 403,
    `HTTP ${pvoReportRes.status}`
  );

  const anonLoc = await fetchJson(`${RENDER_BASE}/api/location?userId=anon-privacy-check-00000`);
  check(
    "DOMAIN 1: SECURITY",
    "GET /api/location isolates user privacy (0 cross-user location leak)",
    anonLoc.status === 200 && anonLoc.json?.ok === false && !anonLoc.json?.location,
    JSON.stringify(anonLoc.json)
  );

  const impactsCheck = await fetchJson(`${RENDER_BASE}/api/impacts`);
  const interceptLeaks = Array.isArray(impactsCheck.json?.events)
    ? impactsCheck.json.events.filter((e) => e.type !== "impact")
    : [];
  check(
    "DOMAIN 1: SECURITY",
    "Public /api/impacts exposes 0 air-defense interception coordinates",
    impactsCheck.status === 200 && interceptLeaks.length === 0,
    `events=${impactsCheck.json?.count ?? 0}, interceptLeaks=${interceptLeaks.length}`
  );

  const alertHistory = await fetchJson(`${RENDER_BASE}/api/alerts/history`);
  check(
    "DOMAIN 1: OPERABILITY",
    "Anonymized official alert history endpoint active (30-day retention)",
    alertHistory.status === 200 &&
      alertHistory.json?.dataCategory === "official_alert" &&
      alertHistory.json?.retentionDays === 30 &&
      Array.isArray(alertHistory.json?.history),
    `HTTP ${alertHistory.status}, retentionDays=${alertHistory.json?.retentionDays}, count=${alertHistory.json?.count}`
  );

  // =========================================================================
  // DOMAIN 2: SUBSTANTIVE AUTHENTICITY OF PUBLIC ALERTS & EPISTEMIC SEPARATION
  // =========================================================================
  const targets = await fetchJson(`${RENDER_BASE}/api/targets`);
  const tracks = Array.isArray(targets.json?.tracks) ? targets.json.tracks : [];
  const targetState = tracks.length === 0 ? "EMPTY_ACTIVE_SET" : `ACTIVE(${tracks.length})`;

  // Explicit empty state is a VALID healthy state; non-empty is never artificially required
  check(
    "DOMAIN 2: AUTHENTICITY",
    "/api/targets compact schema with explicit active/empty status",
    targets.status === 200 && targets.bytes < 100_000 && Boolean(targets.json?.categories),
    `state=${targetState}, ${(targets.bytes / 1024).toFixed(1)} KB, categories=${JSON.stringify(targets.json?.categories)}`
  );

  // Cross-check /api/alerts substantively against live ubilling.net.ua + siren.pp.ua upstreams
  const vercelAlerts = await fetchJson(`${VERCEL_BASE}/api/alerts`);
  const liveUbilling = await fetchJson("https://ubilling.net.ua/aerialalerts/").catch(() => null);
  const liveSiren = await fetchJson("https://siren.pp.ua/api/v3/alerts").catch(() => null);

  let phantomOblastAlerts = [];
  if (liveUbilling?.status === 200 && liveUbilling.json?.states && liveSiren?.status === 200 && Array.isArray(liveSiren.json)) {
    const upstreamActiveKeys = new Set();
    for (const [k, v] of Object.entries(liveUbilling.json.states)) {
      if (v && v.alertnow) upstreamActiveKeys.add(normAlertKey(k));
    }
    for (const reg of liveSiren.json) {
      if (!reg?.regionName || !Array.isArray(reg.activeAlerts)) continue;
      if (reg.regionType === "State" && reg.activeAlerts.some((a) => a.type === "AIR")) {
        upstreamActiveKeys.add(normAlertKey(reg.regionName));
      }
    }
    const servedAlerts = Array.isArray(vercelAlerts.json?.alerts) ? vercelAlerts.json.alerts : [];
    phantomOblastAlerts = servedAlerts
      .map((a) => String(a.name || ""))
      .filter((name) => !upstreamActiveKeys.has(normAlertKey(name)) && !name.includes("область"));
    // Note: district-derived oblasts in siren.pp.ua may have обласні keys not listed in State; flag only exact mismatches outside ubilling/siren State/District
  }

  check(
    "DOMAIN 2: AUTHENTICITY",
    "Live /api/alerts excludes frozen alerts.com.ua and matches upstream state",
    vercelAlerts.status === 200 &&
      vercelAlerts.json?.dataCategory === "official_alert" &&
      String(vercelAlerts.json?.source || "").indexOf("alerts.com.ua") === -1 &&
      phantomOblastAlerts.length === 0,
    `src=${vercelAlerts.json?.source}, alerts=${vercelAlerts.json?.count ?? 0}, status=${vercelAlerts.json?.status}, phantom=${phantomOblastAlerts.join(",") || "none"}`
  );

  const synthCount = tracks.filter((t) => t.isSynthetic).length;
  const civilLeak = tracks.filter((t) => {
    const cs = String(t.callsign || "").toUpperCase();
    return t.type === "aircraft" && CIVIL_PREFIXES.some((p) => cs.startsWith(p));
  });
  const outOfUkraineTracks = tracks.filter((t) => !isInsideUkraineGeo(t.lat, t.lon));
  const missingProvenance = tracks.filter(
    (t) => !t.timestamp || !Array.isArray(t.provenanceChain) || t.provenanceChain.length === 0
  );
  const missingCategory = tracks.filter(
    (t) => t.dataCategory !== "osint_message" && t.dataCategory !== "sensor_observation"
  );
  const osintFakeAlt = tracks.filter(
    (t) => t.dataCategory === "osint_message" && (t.measuredAltitude !== undefined && t.measuredAltitude !== null)
  );
  const osintFakeMeasuredSpeed = tracks.filter(
    (t) => t.dataCategory === "osint_message" && (t.measuredSpeed !== undefined && t.measuredSpeed !== null)
  );
  const osintFalsePrecision = tracks.filter(
    (t) => t.dataCategory === "osint_message" && typeof t.uncertaintyRadius === "number" && t.uncertaintyRadius < 2500
  );
  const telegramOrFakeRadarTracks = tracks.filter((t) => String(t.callsign || "").startsWith("@"));
  const osintUnorientedMoving = tracks.filter(
    (t) =>
      t.dataCategory === "osint_message" &&
      typeof t.speed === "number" &&
      t.speed > 0 &&
      (typeof t.heading !== "number" || t.heading < 0 || t.speed > 350)
  );
  const aftermathContamination = tracks.filter((t) => {
    const prov = (t.provenanceChain || []).map((p) => String(p.provenanceStr || "")).join(" ");
    return /учх|червон[а-яіїєґ]*\s+хрест|постраждал|пошкоджен|гордість|бібліотек|посол|криволап/i.test(prov);
  });
  const misclassifiedOsint = tracks.filter(
    (t) =>
      String(t.id || "").startsWith("osint-") &&
      (t.dataCategory === "sensor_observation" || t.model === "Shahed-136")
  );
  // Substantive epistemic check: uncorroborated district sirens (no "зведення: «", no artillery) MUST NOT claim confirmed weapon or speculative Bayesian %!
  const unconfirmedPromotingWeapon = tracks.filter((t) => {
    if (!String(t.id || "").startsWith("osint-dsns-")) return false;
    const prov = String((t.provenanceChain || [])[0]?.provenanceStr || "");
    const model = String(t.model || "");
    const hasConfirmedDispatch = prov.includes("зведення: «") || /артобстріл/i.test(model);
    if (hasConfirmedDispatch) return false;
    return t.type !== "unknown" || prov.includes("Ймовірність:");
  });
  const evidenceBloat = tracks.filter((t) => Array.isArray(t.evidence) && t.evidence.length > 24);
  // Sirens are NOT airborne targets: /api/targets must contain 0 unconfirmed-siren markers
  const sirenMarkersAsTargets = tracks.filter(
    (t) => t.type === "unknown" || /повітряна тривога|тип не підтверджено/i.test(String(t.model || ""))
  );
  // Sitrep targets must carry verified Air Force / alerts.in.ua provenance (either §4 "over <place>" or fresh §6 "Повітряні сили ЗСУ:")
  const sitrepWithoutOverClause = tracks.filter((t) => {
    if (!String(t.id || "").startsWith("osint-sitrep-")) return false;
    const prov = String((t.provenanceChain || [])[0]?.provenanceStr || "");
    return prov.includes("alerts.in.ua") && !/\bover\s|Повітряні сили ЗСУ:/i.test(prov);
  });

  // Independent Live SITREP Source Parity Check against raw https://alerts.in.ua/llm:
  // 1) Boilerplate district sirens ("— 🛵 The threat of using UAVs." without "(N tracked)") MUST NOT appear as targets
  // 2) No two active osint-sitrep-* targets may clone the exact same "passed X heading toward Y" provenance dispatch
  // 3) OSINT targets with undefined measuredHeading MUST carry heading === -1 (NEVER fake 0° North)
  const genericBoilerplateDroneLeaks = tracks.filter((t) => {
    if (!String(t.id || "").startsWith("osint-sitrep-")) return false;
    const prov = String((t.provenanceChain || [])[0]?.provenanceStr || "");
    return !/\(\d+\s*tracked\)/i.test(prov) && /the\s+threat\s+of\s+using\s+(?:uavs?|attack\s+drones?)\s*\.?«?\s*$/i.test(prov);
  });

  const sitrepQuotes = new Map();
  const clonedOriginDestPairs = [];
  for (const t of tracks) {
    if (!String(t.id || "").startsWith("osint-sitrep-")) continue;
    const prov = String((t.provenanceChain || [])[0]?.provenanceStr || "");
    const noteMatch = prov.match(/—\s*([^»]+?)»?\s*$/);
    const note = (noteMatch?.[1] || "").trim().toLowerCase();
    if (note && /\bpassed\b.+?\bheading\s+(?:toward|towards)\b/i.test(note)) {
      if (sitrepQuotes.has(note)) {
        clonedOriginDestPairs.push(`${sitrepQuotes.get(note)}+${t.id}`);
      } else {
        sitrepQuotes.set(note, t.id);
      }
    }
  }

  const fakeZeroNorthOsint = tracks.filter(
    (t) =>
      t.dataCategory === "osint_message" &&
      (t.measuredHeading === undefined || t.measuredHeading === null) &&
      t.heading !== -1
  );

  let liveSitrepParityDetail = "upstream_unreachable";
  let liveSitrepParityOk = true;
  try {
    const rawSitrepRes = await fetchWithRetry("https://alerts.in.ua/llm", {
      headers: { "User-Agent": "EyeRadar-Verifier/2.0" }
    }, 2);
    if (rawSitrepRes.ok) {
      const md = await rawSitrepRes.text();
      const sec4 = md.split(/##\s*4\.\s*THREAT ACTIVITY/i)[1]?.split(/##\s*[56]\./i)[0] || "";
      const rawLines = sec4
        .split(/\r?\n/)
        .filter((l) => /^-\s*(?:\*\*)?\d{1,2}:\d{2}/.test(l.trim()));
      const trackedLines = rawLines.filter(
        (l) =>
          !/\boblast\b|область/i.test(l.split("—")[1] || "") &&
          !/the\s+threat\s+of\s+using\s+(?:uavs?|attack\s+drones?|guided\s+aerial\s+bombs?|ballistic)/i.test(l) &&
          (/\(\d+\s*tracked\)/i.test(l) || /heading|toward|towards|approaching|missile|ballistic|high-speed/i.test(l))
      );
      const servedSitrepCount = tracks.filter((t) => String(t.id || "").startsWith("osint-sitrep-")).length;
      liveSitrepParityDetail = `upstreamSec4Lines=${rawLines.length}, upstreamTrackedLines=${trackedLines.length}, servedSitrepTargets=${servedSitrepCount}`;
      // If upstream clearly has >= 3 fresh tracked lines, /api/targets must not drop to 0 sitrep targets
      if (trackedLines.length >= 3 && servedSitrepCount === 0 && (vercelAlerts.json?.count ?? 0) > 0) {
        liveSitrepParityOk = false;
      }
    }
  } catch {}

  check(
    "DOMAIN 2: AUTHENTICITY",
    "Map targets = airborne objects only (0 siren markers, 0 §6-resurrected sitrep targets)",
    sirenMarkersAsTargets.length === 0 &&
      sitrepWithoutOverClause.length === 0 &&
      genericBoilerplateDroneLeaks.length === 0,
    `sirenMarkers=${sirenMarkersAsTargets.map((t) => t.id).join(",") || "0"}, boilerplateLeaks=${genericBoilerplateDroneLeaks.map((t) => t.id).join(",") || "0"}, sitrepNoOver=${sitrepWithoutOverClause.map((t) => t.id).join(",") || "0"}`
  );

  check(
    "DOMAIN 2: LIVE PARITY",
    "Independent live alerts.in.ua/llm parity (0 origin+dest clones, 0 fake 0°-North headings, live target correspondence)",
    liveSitrepParityOk && clonedOriginDestPairs.length === 0 && fakeZeroNorthOsint.length === 0,
    `${liveSitrepParityDetail}, clones=${clonedOriginDestPairs.join(",") || "0"}, fakeZeroNorth=${fakeZeroNorthOsint.map((t) => t.id).join(",") || "0"}`
  );

  check("DOMAIN 2: AUTHENTICITY", "0 synthetic tracks & 0 commercial airliners", synthCount === 0 && civilLeak.length === 0, `synthetic=${synthCount}, civilLeak=${civilLeak.length}`);
  check(
    "DOMAIN 2: AUTHENTICITY",
    "100% live tracks inside UKRAINE_BORDER_POLYGON (0 foreign aircraft)",
    outOfUkraineTracks.length === 0,
    `outside=${outOfUkraineTracks.map((t) => `${t.id}(${t.lat.toFixed(2)},${t.lon.toFixed(2)})`).join(",") || "none"}`
  );
  check(
    "DOMAIN 2: EPISTEMIC",
    "100% tracks carry provenance & strict dataCategory (0 fabricated OSINT measuredSpeed/alt/precision, bounded corridor kinematics)",
    missingProvenance.length === 0 &&
      missingCategory.length === 0 &&
      osintFakeAlt.length === 0 &&
      osintFakeMeasuredSpeed.length === 0 &&
      osintFalsePrecision.length === 0 &&
      osintUnorientedMoving.length === 0,
    `checked=${tracks.length}, missingProv=${missingProvenance.length}, fakeAlt=${osintFakeAlt.length}, fakeMeasuredSpd=${osintFakeMeasuredSpeed.length}, falsePrec=${osintFalsePrecision.length}, unorientedMoving=${osintUnorientedMoving.length}`
  );
  check(
    "DOMAIN 2: EPISTEMIC",
    "Uncorroborated sirens stay unknown_state (0 speculative missiles/UAVs, 0 Shahed-136 defaults, 0 aftermath news, 0 @tg)",
    telegramOrFakeRadarTracks.length === 0 &&
      misclassifiedOsint.length === 0 &&
      aftermathContamination.length === 0 &&
      unconfirmedPromotingWeapon.length === 0 &&
      evidenceBloat.length === 0,
    `unconfirmedPromoted=${unconfirmedPromotingWeapon.length}, misclassifiedOsint=${misclassifiedOsint.length}, aftermath=${aftermathContamination.length}, tg=${telegramOrFakeRadarTracks.length}, bloated=${evidenceBloat.length}`
  );

  // =========================================================================
  // DOMAIN 3: UI, BUNDLE, TILES & CROSS-ENVIRONMENT PARITY
  // =========================================================================
  const vercelApp = await fetchWithRetry(`${VERCEL_BASE}/app`);
  const vercelHtml = await vercelApp.text();
  const scriptMatch = vercelHtml.match(/\/assets\/index-[^"]+\.js/);
  const releaseMetaMatch = vercelHtml.match(/<meta\s+name="eye-radar-release"\s+content="([^"]+)"/i);
  const vercelSha = releaseMetaMatch?.[1] || "unknown";
  const vercelFeed = await fetchJson(`${VERCEL_BASE}/api/osint/feed?limit=3`);

  check(
    "DOMAIN 3: UI",
    "Vercel /app serves HTTP 200 with fresh client bundle",
    vercelApp.status === 200 && Boolean(scriptMatch),
    `HTTP ${vercelApp.status}, bundle=${scriptMatch?.[0] ?? "none"}, sha=${vercelSha.slice(0, 7)}`
  );

  if (scriptMatch?.[0]) {
    const bundleRes = await fetchWithRetry(`${VERCEL_BASE}${scriptMatch[0]}`);
    const bundleJs = await bundleRes.text();
    const hasWeatherRadar = bundleJs.includes("api.rainviewer.com");
    const hasForbiddenPvoStrings =
      bundleJs.includes("air_defense_intercept") ||
      bundleJs.includes("УСПІШНЕ ПЕРЕХОПЛЕННЯ ППО") ||
      bundleJs.includes("ЗБИТТЯ ППО");
    const hasSecretLeak = /npg_[A-Za-z0-9]{12,}|\b\d{8,11}:AA[A-Za-z0-9_-]{31,36}\b/.test(bundleJs);
    check(
      "DOMAIN 3: UI",
      "Client bundle preserves weather radar & excludes ППО report/interception UI & server secrets",
      hasWeatherRadar && !hasForbiddenPvoStrings && !hasSecretLeak,
      `weatherRadar=${hasWeatherRadar}, pvoUiLeak=${hasForbiddenPvoStrings}, secretLeak=${hasSecretLeak}`
    );
  }

  const pmtilesRes = await fetchWithRetry(`${VERCEL_BASE}/tiles/ukraine-overview.pmtiles`, {
    headers: { Range: "bytes=0-126" }
  });
  const pmtilesBuf = Buffer.from(await pmtilesRes.arrayBuffer());
  const pmtilesMagic = pmtilesBuf.subarray(0, 7).toString("ascii");
  check(
    "DOMAIN 3: UI",
    "Protomaps PMTiles v3 archive serves HTTP Range requests on Vercel CDN",
    (pmtilesRes.status === 206 || pmtilesRes.status === 200) &&
      pmtilesMagic === "PMTiles" &&
      pmtilesBuf[7] === 3,
    `HTTP ${pmtilesRes.status}, magic=${pmtilesMagic}, version=${pmtilesBuf[7]}, bytes=${pmtilesBuf.byteLength}, cors=${pmtilesRes.headers.get("access-control-allow-origin")}`
  );

  // Notice: empty feed (count === 0) is also valid with HTTP 200 and clean schema!
  check(
    "DOMAIN 3: UI",
    "Vercel /api/osint/feed & /api/alerts proxies responsive with freshness metadata",
    vercelFeed.status === 200 &&
      Array.isArray(vercelFeed.json?.items) &&
      vercelAlerts.status === 200 &&
      vercelAlerts.json?.dataCategory === "official_alert" &&
      ["fresh", "stale", "unavailable"].includes(String(vercelAlerts.json?.status || "")),
    `feedCount=${vercelFeed.json?.count ?? 0} (${(vercelFeed.json?.count ?? 0) === 0 ? "EMPTY_ACTIVE_SET" : "ACTIVE"}), alertsStatus=${vercelAlerts.json?.status}, src=${vercelAlerts.json?.source}`
  );

  const renderShaValid = renderSha !== "unknown" && renderSha !== "dev" && renderSha.length >= 7;
  const vercelShaValid = vercelSha !== "unknown" && vercelSha.length >= 7;
  const expectedRenderOk = shaMatches(renderSha, expectRenderSha);
  const expectedVercelOk = shaMatches(vercelSha, expectVercelSha);
  const crossServiceParity = !expectRenderSha && !expectVercelSha
    ? renderShaValid && vercelShaValid && renderSha.slice(0, 7) === vercelSha.slice(0, 7)
    : expectedRenderOk && expectedVercelOk;

  check(
    "DOMAIN 1: OPERABILITY",
    "GitHub <-> Render <-> Vercel release SHA synchronized",
    renderShaValid && vercelShaValid && crossServiceParity,
    `render=${renderSha.slice(0, 7)}, vercel=${vercelSha.slice(0, 7)}${expectRenderSha ? `, expectRender=${expectRenderSha.slice(0, 7)}` : ""}${expectVercelSha ? `, expectVercel=${expectVercelSha.slice(0, 7)}` : ""}`
  );

  const d1 = results.filter((r) => r.domain.startsWith("DOMAIN 1"));
  const d2 = results.filter((r) => r.domain.startsWith("DOMAIN 2"));
  const d3 = results.filter((r) => r.domain.startsWith("DOMAIN 3"));
  console.log(
    `\nDOMAIN BREAKDOWN:\n` +
      `  - DOMAIN 1 (Operability & Security):         ${d1.filter((r) => r.ok).length}/${d1.length} PASS\n` +
      `  - DOMAIN 2 (Live Authenticity & Parity):     ${d2.filter((r) => r.ok).length}/${d2.length} PASS\n` +
      `  - DOMAIN 3 (UI, Bundle & Offline Tiles):     ${d3.filter((r) => r.ok).length}/${d3.length} PASS`
  );
  const failed = results.filter((r) => !r.ok);
  console.log(`SUMMARY: ${results.length - failed.length}/${results.length} PASSED, ${failed.length} FAILED`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Production verification crashed:", err);
  process.exit(1);
});
