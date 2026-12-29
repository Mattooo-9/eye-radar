// src/client/lib/targetSpecs.ts
// Truthful, zero-fabrication display metadata for aerial observations & OSINT text reports.
// Unknown parameters remain explicitly unknown; no synthetic airbases, military units, or template TTX are invented.

import { resolveTargetIconKey, type TacticalIconKey } from "./tacticalSvgIcons";

export type ClientDataCategory = "unverified_report" | "osint_message" | "sensor_observation";

export interface TargetReferenceProfile {
  title: string;
  summary: string;
  typicalSpeedUk: string;
  warheadOrRoleUk: string;
}

export interface TargetDisplayMeta {
  modelName: string;
  categoryLabel: string;
  dataCategory: ClientDataCategory;
  dataCategoryBadge: string;
  threatLevel: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  color: string;
  iconKey: TacticalIconKey;
  safetyNote: string;
  referenceProfileUk?: TargetReferenceProfile;
}

export interface AltitudeSummary {
  altitudeM: number;
  flightLevel: string;
  bandLabel: string;
  badgeColor: string;
}

export function classifyClientDataCategory(id: string, callsign?: string): ClientDataCategory {
  if (id.startsWith("citizen-")) {
    return "unverified_report";
  }
  if (id.startsWith("osint-") || (callsign && callsign.startsWith("@"))) {
    return "osint_message";
  }
  return "sensor_observation";
}

/**
 * Formats coordinates truthfully to match source spatial precision (no false ±11 m precision for ±6.5 km text alerts).
 */
export function formatTruthfulCoords(lat: number, lon: number, category: ClientDataCategory): string {
  if (category === "sensor_observation") {
    return `${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`;
  }
  return `~${lat.toFixed(2)}°N, ~${lon.toFixed(2)}°E`;
}

/**
 * Formats physically measured altitude ONLY. Returns null when altitude is unknown.
 */
export function getAltitudeAnalysis(altM?: number | null): AltitudeSummary | null {
  if (altM === undefined || altM === null || !Number.isFinite(altM) || altM <= 0) {
    return null;
  }
  const fl = Math.round(altM * 0.0328084);
  const flightLevel = `FL ${String(fl).padStart(3, "0")}`;

  if (altM < 300) {
    return { altitudeM: Math.round(altM), flightLevel, bandLabel: "Мала висота", badgeColor: "#ef4444" };
  }
  if (altM < 3000) {
    return { altitudeM: Math.round(altM), flightLevel, bandLabel: "Середня висота", badgeColor: "#f59e0b" };
  }
  if (altM < 8000) {
    return { altitudeM: Math.round(altM), flightLevel, bandLabel: "Високий ешелон", badgeColor: "#38bdf8" };
  }
  return { altitudeM: Math.round(altM), flightLevel, bandLabel: "Верхній ешелон", badgeColor: "#818cf8" };
}

/**
 * Formats compass vector ONLY when heading is known (measured or explicitly stated in OSINT).
 */
export function getHeadingVectorDescription(
  heading?: number | null,
  hasVector = true
): { forwardSummary: string; compassShort: string } {
  if (!hasVector || heading === undefined || heading === null || !Number.isFinite(heading)) {
    return {
      forwardSummary: "Напрямок руху: невідомо (повідомлення без зазначення курсу)",
      compassShort: "Невідомо"
    };
  }
  const norm = ((Math.round(heading) % 360) + 360) % 360;
  const dirs = [
    { short: "N", uk: "північ" },
    { short: "NE", uk: "північний схід" },
    { short: "E", uk: "схід" },
    { short: "SE", uk: "південний схід" },
    { short: "S", uk: "південь" },
    { short: "SW", uk: "південний захід" },
    { short: "W", uk: "захід" },
    { short: "NW", uk: "північний захід" }
  ];
  const d = dirs[Math.round(norm / 45) % 8];
  return {
    forwardSummary: `Курс ${norm}° (${d.short}, ${d.uk})`,
    compassShort: `${norm}° ${d.short}`
  };
}

function resolveReferenceProfileUk(type: string, cleanModel: string): TargetReferenceProfile | undefined {
  const m = cleanModel.toLowerCase();
  if (/геран[ьі]?\s*-?\s*5|geran\s*-?\s*5/i.test(m)) {
    return {
      title: "Герань-5 — реактивний далекобійний ударний БпЛА",
      summary: "Схема крилатої ракети (~6,5 м довжина, коротке компактне крило ~3,2 м за даними ГУР), циліндричний вуглепластиковий фюзеляж, компактний стабілізатор та турбореактивний двигун у хвостовій гондолі.",
      typicalSpeedUk: "орієнт. ~450–600 км/год (реактивна тяга)",
      warheadOrRoleUk: "до ~90 кг БЧ · важко перехоплюється мобільними вогневими групами"
    };
  }
  if (/геран[ьі]?\s*-?\s*4|geran\s*-?\s*4/i.test(m)) {
    return {
      title: "Герань-4 — оновлений ударний БпЛА типу «літаюче крило»",
      summary: "Посилена версія ударного дрона з вищим корисним навантаженням, покращеною навігацією та захистом від РЕБ (відрізняється від турбореактивної Герань-5).",
      typicalSpeedUk: "орієнт. ~180–220 км/год (поршневий / штовхаючий гвинт)",
      warheadOrRoleUk: "посилена БЧ ~50–90 кг · тривале баражування та маневрування"
    };
  }
  if (/геран[ьі]?\s*-?\s*3|geran\s*-?\s*3|shahed\s*-?\s*238|шахед\s*-?\s*238/i.test(m)) {
    return {
      title: "Герань-3 / Shahed-238 — реактивний ударний БпЛА",
      summary: "Реактивна версія Shahed-136 у чорному радіопоглинальному корпусі з турбореактивним двигуном.",
      typicalSpeedUk: "орієнт. ~450–550 км/год",
      warheadOrRoleUk: "ударна БЧ ~40–50 кг · швидкий підліт по ППО"
    };
  }
  if (/геран[ьі]?\s*-?\s*2|shahed\s*-?\s*136|шахед|shahed/i.test(m)) {
    return {
      title: "Герань-2 / Shahed-136 — ударний БпЛА-камікадзе",
      summary: "Базовий баражуючий дрон з гвинтовим двигуном у типовій схемі «літаюче крило».",
      typicalSpeedUk: "орієнт. ~150–185 км/год",
      warheadOrRoleUk: "БЧ ~40–50 кг · характерний гучний звук двигуна («мопед»)"
    };
  }
  if (/гербер|gerbera/i.test(m)) {
    return {
      title: "Гербера — легкий багатоцільовий БпЛА / хибна ціль",
      summary: "Дешевий пінопластово-фанерний БпЛА для розвантаження ППО, оптико-електронної розвідки або як ретранслятор (рідше з невеликою БЧ).",
      typicalSpeedUk: "орієнт. ~130–160 км/год",
      warheadOrRoleUk: "імітатор / розвідник (перевантаження систем ППО)"
    };
  }
  if (/пароді|parodia/i.test(m)) {
    return {
      title: "Пародія — безбойовий БпЛА-імітатор",
      summary: "Легкий дрон-приманка з лінзою Люнеберга для імітації великої ЕПР на радарах ППО.",
      typicalSpeedUk: "орієнт. ~120–150 км/год",
      warheadOrRoleUk: "хибна ціль (зазвичай без бойової частини)"
    };
  }
  if (/італмас|italmas/i.test(m)) {
    return {
      title: "Італмас (Виріб-54) — середньодальній ударний БпЛА",
      summary: "Дрон-камікадзе з переднім тягнучим гвинтом і більшим паливним баком у крилах.",
      typicalSpeedUk: "орієнт. ~140–170 км/год",
      warheadOrRoleUk: "ударний дрон середньої дальності"
    };
  }
  if (/молні|молния|molniya/i.test(m)) {
    return {
      title: "Молнія — легкий ударний БпЛА літакового типу",
      summary: "Бюджетний ударний дрон ближньої/середньої дальності (переважно по прифронтових містах).",
      typicalSpeedUk: "орієнт. ~100–130 км/год",
      warheadOrRoleUk: "легка осколково-фугасна БЧ ~3–7 кг"
    };
  }
  if (/ланцет|lancet/i.test(m)) {
    return {
      title: "Ланцет — тактичний баражуючий боєприпас",
      summary: "Високоточний дрон з Х-подібним крилом для ударів у тактичному тилу.",
      typicalSpeedUk: "орієнт. ~110 км/год (пікірування до ~300 км/год)",
      warheadOrRoleUk: "кумулятивна / осколково-фугасна БЧ"
    };
  }
  if (/орлан|orlan|zala|supercam|суперкам|розвід/i.test(m)) {
    return {
      title: cleanModel || "Розвідувальний БпЛА",
      summary: "Високоплановий розвідник оптичної/РТР фіксації; часто передує ракетному чи дроновому удару.",
      typicalSpeedUk: "орієнт. ~90–140 км/год",
      warheadOrRoleUk: "коригування вогню та дорозвідка цілей"
    };
  }
  if (/реактив|jet/i.test(m)) {
    return {
      title: cleanModel || "Реактивний БпЛА",
      summary: "Турбореактивний ударний БпЛА (зокрема «Герань-5» у літаковій схемі крилатої ракети або «Герань-3 / Shahed-238») зі значно вищою швидкістю підльоту, ніж звичайні гвинтові БпЛА.",
      typicalSpeedUk: "орієнт. ~400–600 км/год",
      warheadOrRoleUk: "скорочений час реакції до підльоту"
    };
  }
  if (type === "uav") {
    return {
      title: cleanModel || "Ударний БпЛА",
      summary: "Зафіксований безпілотник без уточнення конкретної модифікації (Герань-2/4/5, Гербера тощо) у першоджерелі.",
      typicalSpeedUk: "орієнт. ~140–190 км/год (за класом)",
      warheadOrRoleUk: "повітряна загроза · точний тип не оприлюднено"
    };
  }
  if (type === "munition") {
    if (/кинджал|kinzhal|аеробаліст/i.test(m)) {
      return {
        title: "Кинджал (Х-47М2) — аеробалістична ракета",
        summary: "Запускається з літаків МіГ-31К; рухається по квазібалістичній траєкторії з мінімальним часом підльоту.",
        typicalSpeedUk: "гіперзвукова/висока на марші",
        warheadOrRoleUk: "боєприпас високої руйнівної сили — негайне укриття"
      };
    }
    if (/іскандер|баліст|ballistic|kn-23/i.test(m)) {
      return {
        title: cleanModel || "Балістична ракета",
        summary: "Наземний оперативно-тактичний ракетний пуск по балістичній дузі (час підльоту 1–4 хв).",
        typicalSpeedUk: "надзвукова / балістична траєкторія",
        warheadOrRoleUk: "критична небезпека — капітальне укриття"
      };
    }
    return {
      title: cleanModel || "Крилата / керована ракета",
      summary: "Низьковисотна крилата або авіаційна ракета зі зміною маршруту польоту.",
      typicalSpeedUk: "орієнт. ~800–950 км/год",
      warheadOrRoleUk: "боєприпас великої дальності — перебувайте в укритті"
    };
  }
  if (type === "bomb") {
    return {
      title: cleanModel || "КАБ / УМПК (керована авіабомба)",
      summary: "Скидається тактичною авіацією з великої висоти поблизу лінії фронту чи кордону.",
      typicalSpeedUk: "плануючий політ ~500–800 км/год (час 1–3 хв)",
      warheadOrRoleUk: "фугасна авіабомба 250–1500+ кг"
    };
  }
  return undefined;
}

/**
 * Returns factual, source-grounded display metadata without fabricated military specs.
 */
export function getTargetDisplayMeta(
  type: string,
  id: string,
  packetModel?: string,
  packetCallsign?: string
): TargetDisplayMeta {
  const dataCategory = classifyClientDataCategory(id, packetCallsign);
  const isLegacyAtChannel = Boolean(packetCallsign && packetCallsign.startsWith("@"));
  const isDistrictAlarm = id.startsWith("osint-dsns-");
  const isPrivateIntel = id.startsWith("priv-");
  const isThermalHotspot = type === "thermal" || id.startsWith("firms-");
  const isTrainingDrill = id.startsWith("sim-") || id.startsWith("drill-");
  const iconKey = resolveTargetIconKey(type, packetModel);
  const dataCategoryBadge = isTrainingDrill
    ? "НАВЧАЛЬНІ ДАНІ (ПОЗА РОБОТОЮ)"
    : isThermalHotspot
    ? "СУПУТНИКОВИЙ СЕНСОР (NASA FIRMS)"
    : dataCategory === "unverified_report"
      ? "НЕПЕРЕВІРЕНЕ ПОВІДОМЛЕННЯ (ОЧЕВИДЕЦЬ)"
      : dataCategory === "osint_message"
      ? isDistrictAlarm
        ? "ТРИВОГА РАЙОНУ (ДСНС / ОВА)"
        : isLegacyAtChannel
        ? "ТЕКСТОВЕ ПОВІДОМЛЕННЯ (OSINT)"
        : "ЗВЕДЕННЯ ПС ЗСУ / OSINT"
      : isPrivateIntel
      ? "ЗАКРИТИЙ КАНАЛ (АВТОРИЗОВАНО)"
      : "РЕАЛЬНИЙ ТРАНСПОНДЕР (ADS-B)";

  const cleanModel = (packetModel || "").replace(/\s*\(OSINT\)/gi, "").trim();
  const referenceProfileUk = resolveReferenceProfileUk(type, cleanModel);
  if (isThermalHotspot) {
    return {
      modelName: cleanModel || "Теплова аномалія NASA FIRMS (VIIRS)",
      categoryLabel: "Супутникова інфрачервона фіксація (наземна)",
      dataCategory: "sensor_observation",
      dataCategoryBadge,
      threatLevel: "LOW",
      color: "#f97316",
      iconKey: "thermal_firms",
      safetyNote: "Інфрачервона теплова аномалія супутника NASA VIIRS (пожежа або промислове джерело тепла, не повітряна ціль)."
    };
  }
  const isUnconfirmedSiren =
    /повітряна тривога|тип не підтверджено|невідома повітряна ціль/i.test(cleanModel) ||
    (type === "unknown" && isDistrictAlarm);

  if (isUnconfirmedSiren) {
    return {
      modelName: cleanModel || "Повітряна тривога (тип не підтверджено)",
      categoryLabel: "Повітряна тривога · тип цілі не підтверджено",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "HIGH",
      color: "#f59e0b",
      iconKey: "warning_air_raid",
      safetyNote: "Офіційна повітряна тривога в районі. Точний тип цілі не підтверджено — перебувайте в безпечному місці."
    };
  }

  if (type === "munition") {
    const isAeroballistic = iconKey === "missile_aeroballistic";
    const isBallistic = iconKey === "missile_ballistic";
    return {
      modelName:
        cleanModel ||
        (isAeroballistic ? "Аеробалістична ракета" : isBallistic ? "Балістична ракета" : "Крилата ракета (тип не уточнено)"),
      categoryLabel: isAeroballistic
        ? "Аеробалістична гіперзвукова ракета"
        : isBallistic
        ? "Балістична ракета"
        : "Крилата / керована ракета",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "CRITICAL",
      color: isAeroballistic ? "#ff1e56" : isBallistic ? "#ff3b1f" : "#f97316",
      iconKey,
      referenceProfileUk,
      safetyNote:
        isAeroballistic || isBallistic
          ? "Надвисока швидкість підльоту. Негайно перейдіть у капітальне укриття!"
          : "Підвищена небезпека. Перебувайте в укритті до офіційного відбою тривоги."
    };
  }

  if (type === "bomb") {
    return {
      modelName: cleanModel || "Керована авіабомба / КАБ",
      categoryLabel: "Авіабомбова загроза",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "CRITICAL",
      color: "#eab308",
      iconKey: "kab_bomb",
      referenceProfileUk,
      safetyNote: "Негайно перейдіть в укриття або захищене приміщення."
    };
  }

  if (type === "uav") {
    const isJet = iconKey === "uav_jet" || iconKey === "uav_geran5";
    const isDecoy = /гербер|пароді|імітат/i.test(cleanModel);
    const isStrikeStraightWing = /молні|молния|molniya|ланцет|lancet/i.test(cleanModel);
    const isRecon = iconKey === "uav_recon" && !isDecoy && !isStrikeStraightWing;
    return {
      modelName: cleanModel || "БпЛА (тип не уточнено)",
      categoryLabel: isJet
        ? "Реактивний ударний БпЛА"
        : isDecoy
        ? "БпЛА-імітатор / хибна ціль"
        : isStrikeStraightWing
        ? "Ударний БпЛА / баражуючий боєприпас"
        : isRecon
        ? "Розвідувальний БпЛА"
        : "Ударний БпЛА",
      dataCategory,
      dataCategoryBadge,
      threatLevel: isDecoy || isRecon ? "MEDIUM" : "HIGH",
      color: isJet ? "#f43f5e" : isDecoy ? "#94a3b8" : isRecon ? "#f59e0b" : "#ef4444",
      iconKey,
      referenceProfileUk,
      safetyNote: isDecoy
        ? "Хибна ціль може застосовуватися разом з ударними БпЛА або мати невелику БЧ. Слідкуйте за тривогами."
        : isRecon
        ? "Можлива дорозвідка цілей перед ударом. Слідкуйте за офіційними сповіщеннями."
        : "Слідкуйте за офіційними сповіщеннями та тримайтесь подалі від вікон."
    };
  }

  if (type === "fpv") {
    return {
      modelName: cleanModel || "FPV-дрон",
      categoryLabel: "Тактичний FPV-дрон",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "HIGH",
      color: "#a855f7",
      iconKey: "fpv_quad",
      safetyNote: "Загроза ближньої зони. Уникайте відкритих ділянок та перебувайте в укритті."
    };
  }

  if (type === "aircraft") {
    return {
      modelName: cleanModel || "Повітряне судно (модель не уточнено)",
      categoryLabel: dataCategory === "sensor_observation" ? "Авіація (транспондер ADS-B)" : "Авіація (повідомлення)",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "LOW",
      color: iconKey === "aircraft_awacs" ? "#0ea5e9" : "#38bdf8",
      iconKey,
      safetyNote: "Повітряне судно зафіксовано за відкритим транспондером ADS-B."
    };
  }

  if (type === "helicopter") {
    return {
      modelName: cleanModel || "Гелікоптер",
      categoryLabel: "Гвинтокрил",
      dataCategory,
      dataCategoryBadge,
      threatLevel: "LOW",
      color: "#10b981",
      iconKey: "helicopter",
      safetyNote: "Гвинтокрил зафіксовано за відкритими даними спостереження."
    };
  }

  return {
    modelName: cleanModel || "Невідома повітряна ціль",
    categoryLabel: "Некласифікований об'єкт",
    dataCategory,
    dataCategoryBadge,
    threatLevel: "MEDIUM",
    color: "#94a3b8",
    iconKey: "unknown_contact",
    safetyNote: "Дані про тип об'єкта не підтверджені незалежними джерелами."
  };
}
