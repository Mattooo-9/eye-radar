// src/server/domain/opsecGuard.ts
// Operational security (OPSEC) filter preventing any coordinates of Ukrainian air-defense (ППО),
// mobile fire groups, military radar stations (РЛС), SAM launchers, airbases, or military infrastructure
// from entering public endpoints, map layers, citizen reports, WebSocket broadcasts, or public feeds.

const PROTECTED_DEFENSE_INFRASTRUCTURE_RE =
  /(?:позиці[їяй]|розташуванн[яі]|локаці[яїй]|координат[иа]|місце\s+пуску|базуванн[яі])\s+(?:ппо|зрк|рлс|радар|зсу|мвг)|мобільн[аої]\s+вогнев[аої]\s+груп|\bмвг\b|військов[а-яіїєґ']*\s+(?:радар|рлс|аеродром|частин[аиу]|об['’]єкт|інфраструктур|склад)|радіолокаційн[а-яіїєґ']*\s+станці|\bрлс\b|\bpatriot\b|\bnasams\b|\biris-?t\b|\bgepard\b|\bс-300\b|\bs-300\b/i;

const CITIZEN_PVO_OR_MILITARY_REPORT_RE =
  /air_defense|intercept|робота\s+ппо|працює\s+ппо|збито|збили|перехоп|мобільн[а-яіїєґ']*\s+вогнев|\bмвг\b|\bрлс\b|\bрадар|\bзрк\b|\bpatriot\b|\bnasams\b|\biris-?t\b|\bgepard\b|військов[а-яіїєґ']*\s+(?:аеродром|частин|об['’]єкт|склад|радар)|позиці[їяй]\s+(?:ппо|зсу)/i;

/**
 * Returns true if text attempts to describe or pinpoint Ukrainian air-defense positions,
 * military radars (РЛС), mobile fire groups, SAM systems, airbases, or military infrastructure.
 */
export function isProtectedDefenseInfrastructureText(text?: string | null): boolean {
  if (!text) return false;
  return PROTECTED_DEFENSE_INFRASTRUCTURE_RE.test(text);
}

/**
 * Returns true if a public citizen report (category or comment) attempts to report
 * air-defense activity, interceptions, mobile fire groups, military radars, or military facilities.
 */
export function isCitizenAirDefenseOrMilitaryReport(reportType?: string | null, comment?: string | null): boolean {
  const combined = `${reportType ?? ""} ${comment ?? ""}`;
  return CITIZEN_PVO_OR_MILITARY_REPORT_RE.test(combined);
}
