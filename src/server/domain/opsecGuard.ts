// src/server/domain/opsecGuard.ts
// Operational security (OPSEC) filter preventing any coordinates of Ukrainian air-defense (ППО),
// mobile fire groups, military radar stations (РЛС), SAM launchers, airbases, or military infrastructure
// from entering public endpoints, map layers, citizen reports, WebSocket broadcasts, or public feeds.

const CONFUSABLE_MAP: Record<string, string> = {
  a: "а",
  c: "с",
  e: "е",
  h: "н",
  i: "і",
  k: "к",
  m: "м",
  o: "о",
  p: "р",
  t: "т",
  x: "х",
  y: "у"
};

function normalizeForOpsec(text: string): string {
  const lower = text.toLowerCase();
  // Normalize single Latin homoglyphs adjacent to Cyrillic characters so "PЛC" / "рлc" / "MВГ" cannot bypass guards.
  return lower.replace(/[acehkmoptxyi](?=[а-яіїєґ])|(?<=[а-яіїєґ])[acehkmoptxyi]/g, (ch) => CONFUSABLE_MAP[ch] ?? ch);
}

const WB_START = "(?:^|[^а-яіїєґa-z0-9])";
const WB_END = "(?=$|[^а-яіїєґa-z0-9])";

const PROTECTED_DEFENSE_INFRASTRUCTURE_RE = new RegExp(
  `(?:позиці[їяй]|розташуванн[яі]|локаці[яїй]|координат[иа]|місце\\s+пуску|базуванн[яі])\\s+(?:ппо|зрк|рлс|радар|зсу|мвг)|` +
    `мобільн[аої]\\s+вогнев[аої]\\s+груп|` +
    `${WB_START}(?:мвг|рлс|зрк|с-?300|с-?400|s-?300|s-?400|patriot|nasams|iris-?t|gepard|buk|бук)${WB_END}|` +
    `військов[а-яіїєґ']*\\s+(?:радар|рлс|аеродром|частин[аиу]|об['’]єкт|інфраструктур|склад)|` +
    `радіолокаційн[а-яіїєґ']*\\s+станці`,
  "i"
);

const CITIZEN_PVO_OR_MILITARY_REPORT_RE = new RegExp(
  `air[_\\s-]+defen[cs]e|intercept|shot\\s+down|робота\\s+ппо|працює\\s+ппо|збито|збили|збиття|знищено|перехоп|відпрацювал|` +
    `мобільн[а-яіїєґ']*\\s+вогнев|` +
    `${WB_START}(?:мвг|рлс|зрк|с-?300|с-?400|s-?300|s-?400|patriot|nasams|iris-?t|gepard|радар[а-яіїєґ']*)${WB_END}|` +
    `військов[а-яіїєґ']*\\s+(?:аеродром|частин|об['’]єкт|склад|радар)|` +
    `позиці[їяй]\\s+(?:ппо|зсу)`,
  "i"
);

/**
 * Returns true if text attempts to describe or pinpoint Ukrainian air-defense positions,
 * military radars (РЛС), mobile fire groups, SAM systems, airbases, or military infrastructure.
 */
export function isProtectedDefenseInfrastructureText(text?: string | null): boolean {
  if (!text) return false;
  return PROTECTED_DEFENSE_INFRASTRUCTURE_RE.test(normalizeForOpsec(text));
}

/**
 * Returns true if a public citizen report (category or comment) attempts to report
 * air-defense activity, interceptions, mobile fire groups, military radars, or military facilities.
 */
export function isCitizenAirDefenseOrMilitaryReport(reportType?: string | null, comment?: string | null): boolean {
  const combined = `${reportType ?? ""} ${comment ?? ""}`;
  return CITIZEN_PVO_OR_MILITARY_REPORT_RE.test(normalizeForOpsec(combined));
}
