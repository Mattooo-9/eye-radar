// src/client/lib/tacticalSvgIcons.ts
// Single Canonical Source of Truth for EYE RADAR vector SVG pictograms, colors,
// and Ukrainian threat/warning taxonomy across UI cards, drawers, filters, and alerts.

export type TacticalIconKey =
  | "missile_aeroballistic"
  | "missile_ballistic"
  | "missile_cruise"
  | "uav_jet"
  | "uav_geran5"
  | "shahed_prop"
  | "uav_recon"
  | "kab_bomb"
  | "fpv_quad"
  | "aircraft_fighter"
  | "aircraft_awacs"
  | "helicopter"
  | "unknown_contact"
  | "warning_air_raid"
  | "warning_missile_unconfirmed"
  | "warning_artillery"
  | "thermal_firms"
  | "impact_event";

export interface TacticalIconSpec {
  key: TacticalIconKey;
  labelUk: string;
  shortBadgeUk: string;
  color: string;
  paths: Array<{
    d: string;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
    strokeDasharray?: string;
  }>;
  circles?: Array<{
    cx: number;
    cy: number;
    r: number;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
  }>;
}

export const TACTICAL_SVG_ICONS: Record<TacticalIconKey, TacticalIconSpec> = {
  missile_aeroballistic: {
    key: "missile_aeroballistic",
    labelUk: "Аеробалістична ракета",
    shortBadgeUk: "АЕРОБАЛ.",
    color: "#ff1e56",
    paths: [
      {
        d: "M24 3 L27.5 14 L30 29 L38 38 L38 42 L28 38 L24 41 L20 38 L10 42 L10 38 L18 29 L20.5 14 Z",
        fill: "#ff1e56",
        stroke: "#ffe4e6",
        strokeWidth: 1.5
      },
      {
        d: "M24 6 L26 14 L22 14 Z",
        fill: "#fff1f2"
      },
      {
        d: "M20 40 L24 46 L28 40 Z",
        fill: "#fde047"
      }
    ]
  },
  missile_ballistic: {
    key: "missile_ballistic",
    labelUk: "Балістична ракета",
    shortBadgeUk: "БАЛІСТ.",
    color: "#ff3b1f",
    paths: [
      {
        d: "M24 4 L29 14 L29 31 L36 39 L36 42.5 L28.5 39.5 L24 41 L19.5 39.5 L12 42.5 L12 39 L19 31 L19 14 Z",
        fill: "#ff3b1f",
        stroke: "#ffedd5",
        strokeWidth: 1.5
      },
      {
        d: "M24 6 L26.8 13.5 L21.2 13.5 Z",
        fill: "#ffedd5"
      },
      {
        d: "M19 22 L29 22",
        stroke: "#fef08a",
        strokeWidth: 1.6
      },
      {
        d: "M21 40 L24 46 L27 40 Z",
        fill: "#fef08a"
      }
    ]
  },
  missile_cruise: {
    key: "missile_cruise",
    labelUk: "Крилата ракета",
    shortBadgeUk: "КРИЛАТА",
    color: "#f97316",
    paths: [
      {
        d: "M24 4 L27.2 13.5 L27.2 21 L42 29 L42 32.5 L27.2 28 L27 36.5 L34 41.5 L34 43.8 L24 40 L14 43.8 L14 41.5 L21 36.5 L20.8 28 L6 32.5 L6 29 L20.8 21 L20.8 13.5 Z",
        fill: "#f97316",
        stroke: "#fff7ed",
        strokeWidth: 1.4
      },
      {
        d: "M24 8 L24 37",
        stroke: "#fff7ed",
        strokeWidth: 1.2,
        opacity: 0.9
      }
    ]
  },
  uav_geran5: {
    key: "uav_geran5",
    labelUk: "Герань-5 (реактивний БпЛА)",
    shortBadgeUk: "ГЕРАНЬ-5",
    color: "#f43f5e",
    paths: [
      // Real GUR proportions (~6.5m length, ~3.2m compact wingspan -> ~0.50 span/length ratio)
      {
        d: "M18 36.8 H30 V39.5 H18 Z M17.4 35.8 H18.7 V40.4 H17.4 Z M29.3 35.8 H30.6 V40.4 H29.3 Z",
        fill: "#f43f5e",
        stroke: "#ffe4e6",
        strokeWidth: 0.85
      },
      {
        d: "M13.5 23.2 H34.5 V26.8 L27 28.4 H21 L13.5 26.8 Z",
        fill: "#f43f5e",
        stroke: "#ffe4e6",
        strokeWidth: 1.15
      },
      {
        d: "M24 4.2 C26.2 5.0 27.1 8.4 27.1 13.0 V38.8 L26.0 40.8 H22.0 L20.9 38.8 V13.0 C20.9 8.4 21.8 5.0 24 4.2 Z",
        fill: "#f43f5e",
        stroke: "#ffe4e6",
        strokeWidth: 1.25
      },
      {
        d: "M22.4 26.0 H25.6 V40.5 H22.4 Z",
        fill: "#4c0519",
        stroke: "#ffe4e6",
        strokeWidth: 0.75
      },
      {
        d: "M22.2 41.0 L24 46.2 L25.8 41.0 Z",
        fill: "#fde047"
      }
    ]
  },
  uav_jet: {
    key: "uav_jet",
    labelUk: "Реактивний БпЛА",
    shortBadgeUk: "РЕАКТ.",
    color: "#f43f5e",
    paths: [
      {
        d: "M24 4 L27.8 17 L31.5 23 L42 35.5 L42 40.5 L38 40.5 L29 35.5 L27.5 41 L20.5 41 L19 35.5 L10 40.5 L6 40.5 L6 35.5 L16.5 23 L20.2 17 Z",
        fill: "#f43f5e",
        stroke: "#ffe4e6",
        strokeWidth: 1.4
      },
      {
        d: "M21.5 41 L24 46.5 L26.5 41 Z",
        fill: "#fde047"
      }
    ],
    circles: [{ cx: 24, cy: 26, r: 2.1, fill: "#4c0519", stroke: "#ffe4e6", strokeWidth: 0.9 }]
  },
  shahed_prop: {
    key: "shahed_prop",
    labelUk: "Ударний БпЛА",
    shortBadgeUk: "УДАРН.",
    color: "#ef4444",
    paths: [
      {
        d: "M24 5 L28 16.5 L41.5 34.5 L41.5 41 L38 41 L38 36.5 L28 35.5 L24 39 L20 35.5 L10 36.5 L10 41 L6.5 41 L6.5 34.5 L20 16.5 Z",
        fill: "#ef4444",
        stroke: "#fee2e2",
        strokeWidth: 1.4
      },
      {
        d: "M24 9 L24 35 M18 41 L30 41",
        stroke: "#fee2e2",
        strokeWidth: 1.4
      }
    ]
  },
  uav_recon: {
    key: "uav_recon",
    labelUk: "Розвідувальний БпЛА",
    shortBadgeUk: "РОЗВІД.",
    color: "#f59e0b",
    paths: [
      {
        d: "M24 6 L26.6 15.5 L26.6 21.5 L44.5 23.2 L44.5 27.5 L26.4 27.5 L25.8 38 L33.5 39.8 L33.5 43 L24 41.2 L14.5 43 L14.5 39.8 L22.2 38 L21.6 27.5 L3.5 27.5 L3.5 23.2 L21.4 21.5 L21.4 15.5 Z",
        fill: "#f59e0b",
        stroke: "#fef3c7",
        strokeWidth: 1.35
      }
    ],
    circles: [{ cx: 24, cy: 13.5, r: 2.1, fill: "#fef3c7" }]
  },
  kab_bomb: {
    key: "kab_bomb",
    labelUk: "КАБ / УМПК",
    shortBadgeUk: "КАБ",
    color: "#eab308",
    paths: [
      {
        d: "M24 6 L29.2 14.5 L29.2 21.5 L42.5 28 L42.5 32 L28.8 28 L28.5 37 L33.5 41.5 L33.5 43.5 L14.5 43.5 L14.5 41.5 L19.5 37 L19.2 28 L5.5 32 L5.5 28 L18.8 21.5 L18.8 14.5 Z",
        fill: "#eab308",
        stroke: "#fef9c3",
        strokeWidth: 1.4
      },
      {
        d: "M19.5 18.5 L28.5 18.5",
        stroke: "#fef9c3",
        strokeWidth: 1.5
      }
    ]
  },
  fpv_quad: {
    key: "fpv_quad",
    labelUk: "FPV-дрон",
    shortBadgeUk: "FPV",
    color: "#a855f7",
    paths: [
      {
        d: "M12 12 L36 36 M36 12 L12 36",
        stroke: "#e9d5ff",
        strokeWidth: 2.6
      },
      {
        d: "M20 18 H28 A2 2 0 0 1 30 20 V28 A2 2 0 0 1 28 30 H20 A2 2 0 0 1 18 28 V20 A2 2 0 0 1 20 18 Z",
        fill: "#9333ea",
        stroke: "#f3e8ff",
        strokeWidth: 1.3
      }
    ],
    circles: [
      { cx: 12, cy: 12, r: 5.5, fill: "rgba(168,85,247,0.38)", stroke: "#f3e8ff", strokeWidth: 1.3 },
      { cx: 36, cy: 12, r: 5.5, fill: "rgba(168,85,247,0.38)", stroke: "#f3e8ff", strokeWidth: 1.3 },
      { cx: 12, cy: 36, r: 5.5, fill: "rgba(168,85,247,0.38)", stroke: "#f3e8ff", strokeWidth: 1.3 },
      { cx: 36, cy: 36, r: 5.5, fill: "rgba(168,85,247,0.38)", stroke: "#f3e8ff", strokeWidth: 1.3 }
    ]
  },
  aircraft_fighter: {
    key: "aircraft_fighter",
    labelUk: "Тактична авіація",
    shortBadgeUk: "АВІА",
    color: "#38bdf8",
    paths: [
      {
        d: "M24 4 L27 14 L29.5 19.5 L44 28.5 L44 32 L29 28 L28 36 L34.5 41 L34.5 44 L27 40.5 L25.5 42.5 L24 40.5 L22.5 42.5 L21 40.5 L13.5 44 L13.5 41 L20 36 L19 28 L4 32 L4 28.5 L18.5 19.5 L21 14 Z",
        fill: "#38bdf8",
        stroke: "#e0f2fe",
        strokeWidth: 1.3
      },
      {
        d: "M24 11 C25.2 11 25.5 16.5 24 18 C22.5 16.5 22.8 11 24 11 Z",
        fill: "#f0f9ff"
      }
    ]
  },
  aircraft_awacs: {
    key: "aircraft_awacs",
    labelUk: "Спецавіація / ДРЛВ",
    shortBadgeUk: "ДРЛВ",
    color: "#0ea5e9",
    paths: [
      {
        d: "M24 5 L27 14 L29 20 L44 28 L44 31.5 L28.5 28 L27.5 36.5 L34 41.5 L34 44 L24 40.5 L14 44 L14 41.5 L20.5 36.5 L19.5 28 L4 31.5 L4 28 L19 20 L21 14 Z",
        fill: "#0ea5e9",
        stroke: "#e0f2fe",
        strokeWidth: 1.3
      }
    ],
    circles: [{ cx: 24, cy: 28, r: 6.2, fill: "#082f49", stroke: "#f8fafc", strokeWidth: 1.5 }]
  },
  helicopter: {
    key: "helicopter",
    labelUk: "Гелікоптер",
    shortBadgeUk: "ГЕЛІК",
    color: "#10b981",
    paths: [
      {
        d: "M24 10 C28.5 10 30 14 30 20 C30 25 28 28 26 29.5 L25.5 40 L30 39.2 L30 42 L18 42 L18 39.2 L22.5 40 L22 29.5 C20 28 18 25 18 20 C18 14 19.5 10 24 10 Z",
        fill: "#10b981",
        stroke: "#d1fae5",
        strokeWidth: 1.3
      },
      {
        d: "M8 20 L40 20 M24 5 L24 35",
        stroke: "#ecfdf5",
        strokeWidth: 1.8
      }
    ]
  },
  unknown_contact: {
    key: "unknown_contact",
    labelUk: "Невідома повітряна ціль",
    shortBadgeUk: "НЕВІД.",
    color: "#f59e0b",
    paths: [
      {
        d: "M24 6 L24 14 M24 34 L24 42 M6 24 L14 24 M34 24 L42 24",
        stroke: "#fde68a",
        strokeWidth: 2
      }
    ],
    circles: [
      { cx: 24, cy: 24, r: 15, fill: "rgba(245,158,11,0.16)", stroke: "#fbbf24", strokeWidth: 1.6 },
      { cx: 24, cy: 24, r: 5.5, fill: "#f59e0b", stroke: "#fffbeb", strokeWidth: 1.2 }
    ]
  },
  warning_air_raid: {
    key: "warning_air_raid",
    labelUk: "Повітряна тривога",
    shortBadgeUk: "ТРИВОГА",
    color: "#ef4444",
    paths: [
      {
        d: "M24 6 L43 39 H5 Z",
        fill: "rgba(239,68,68,0.24)",
        stroke: "#ef4444",
        strokeWidth: 2.4
      },
      {
        d: "M24 18 V29",
        stroke: "#fecaca",
        strokeWidth: 2.8
      }
    ],
    circles: [{ cx: 24, cy: 34.5, r: 1.9, fill: "#fecaca" }]
  },
  warning_missile_unconfirmed: {
    key: "warning_missile_unconfirmed",
    labelUk: "Ракетна небезпека (координати не підтверджено)",
    shortBadgeUk: "РАКЕТНА",
    color: "#ff1e56",
    paths: [
      {
        d: "M24 4 L43 24 L24 44 L5 24 Z",
        fill: "rgba(255,30,86,0.26)",
        stroke: "#ff1e56",
        strokeWidth: 2.2
      },
      {
        d: "M24 11 L27 18 L27 28 L31 32 L24 30 L17 32 L21 28 L21 18 Z",
        fill: "#ffe4e6"
      }
    ],
    circles: [{ cx: 24, cy: 35.5, r: 1.7, fill: "#fde047" }]
  },
  warning_artillery: {
    key: "warning_artillery",
    labelUk: "Загроза артобстрілу",
    shortBadgeUk: "АРТОБСТРІЛ",
    color: "#f59e0b",
    paths: [
      {
        d: "M8 38 C12 24 24 16 39 11",
        stroke: "#fbbf24",
        strokeWidth: 2.2,
        strokeDasharray: "3 2"
      },
      {
        d: "M24 7 L42 38 H6 Z",
        fill: "rgba(245,158,11,0.18)",
        stroke: "#f59e0b",
        strokeWidth: 2.0
      }
    ],
    circles: [{ cx: 39, cy: 11, r: 2.8, fill: "#fde047" }]
  },
  thermal_firms: {
    key: "thermal_firms",
    labelUk: "Теплова аномалія NASA FIRMS",
    shortBadgeUk: "VIIRS",
    color: "#f97316",
    paths: [
      {
        d: "M25 6 C25 14 34 17 34 27 C34 35 29 41 24 41 C18 41 13 36 13 28 C13 22 17 17 20 14 C19 20 22 22 23 19 C22 14 23 9 25 6 Z",
        fill: "#f97316",
        stroke: "#ffedd5",
        strokeWidth: 1.5
      },
      {
        d: "M24 26 C26.8 29 27 33 24 36 C21 36 20 33 20.5 30.5 C21.5 28 23 27 24 26 Z",
        fill: "#fef08a"
      }
    ]
  },
  impact_event: {
    key: "impact_event",
    labelUk: "Приліт / детонація",
    shortBadgeUk: "ПРИЛІТ",
    color: "#ef4444",
    paths: [
      {
        d: "M24 5 L28 16 L39 10 L32 21 L43 25 L32 29 L38 39 L27 33 L24 43 L20 33 L10 39 L16 29 L5 25 L16 21 L10 10 L20 16 Z",
        fill: "#ef4444",
        stroke: "#fef08a",
        strokeWidth: 1.5
      }
    ],
    circles: [{ cx: 24, cy: 24, r: 4.5, fill: "#fef08a" }]
  }
};

export function resolveTargetIconKey(type: string, model = ""): TacticalIconKey {
  const m = String(model || "");
  if (type === "thermal") return "thermal_firms";
  if (type === "aircraft") {
    return /E-3|E-7|SENTRY|AWACS|ДРЛВ/i.test(m) ? "aircraft_awacs" : "aircraft_fighter";
  }
  if (type === "munition") {
    if (/кинджал|циркон|аеробаліст|kinzhal|zircon|aeroballistic|х-47/i.test(m)) {
      return "missile_aeroballistic";
    }
    if (/баліст|іскандер|ballistic|iskander|kn-23|с-300|с-400/i.test(m)) {
      return "missile_ballistic";
    }
    return "missile_cruise";
  }
  if (type === "bomb") return "kab_bomb";
  if (type === "fpv") return "fpv_quad";
  if (type === "helicopter") return "helicopter";
  if (type === "unknown") return "unknown_contact";
  if (/молні|молния|molniya|ланцет|lancet|розвід|recon|orlan|zala|supercam|орлан|суперкам|гербер|пароді|імітат/i.test(m)) {
    return "uav_recon";
  }
  if (/геран[ьі]?\s*[_-]?\s*5(?!\d)|geran\s*[_-]?\s*5(?!\d)/i.test(m)) return "uav_geran5";
  if (/238|геран[ьі]?\s*[_-]?\s*3(?!\d)|geran\s*[_-]?\s*3(?!\d)/i.test(m)) return "uav_jet";
  if (/реактив|\bjet\b|drone_jet|shahed_jet/i.test(m)) return "uav_geran5";
  if (type === "uav") return "shahed_prop";
  return "unknown_contact";
}

export function getTacticalIconMeta(key: TacticalIconKey): TacticalIconSpec {
  return TACTICAL_SVG_ICONS[key] ?? TACTICAL_SVG_ICONS.unknown_contact;
}
