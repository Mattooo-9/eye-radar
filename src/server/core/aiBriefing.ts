import { env } from "../config/env.js";
import { bearingDegrees, haversineMeters } from "../domain/geo.js";
import type { TrackState } from "../domain/types.js";

export interface AirspaceSummaryRequest {
  tracks: TrackState[];
  userCity?: string;
  userCoords?: { lat: number; lon: number };
  activeAlerts?: string[];
  alertsStatus?: "fresh" | "stale" | "unavailable";
  firmsHotspotsCount?: number;
}

function compassDirectionUk(bearingDeg: number): string {
  const dirs = ["Пн", "ПнСх", "Сх", "ПдСх", "Пд", "ПдЗх", "Зх", "ПнЗх"];
  const idx = Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx] ?? "Пн";
}

function extractSectorLabel(track: TrackState): string {
  const modelParts = (track.model || "").split(" · ").map((s) => s.trim()).filter(Boolean);
  if (modelParts.length >= 2) {
    return modelParts[modelParts.length - 1];
  }
  const callsign = (track.callsign || "").trim();
  if (callsign && !/дснс|пс зсу|ппо|консенсус/i.test(callsign)) return callsign;
  return `${track.lat.toFixed(2)}°N, ${track.lon.toFixed(2)}°E`;
}

function extractCleanModel(track: TrackState): string {
  const modelParts = (track.model || "").split(" · ").map((s) => s.trim()).filter(Boolean);
  if (modelParts.length >= 2) {
    return modelParts.slice(0, -1).join(" · ");
  }
  return track.model || "Повітряна тривога (тип не уточнено)";
}

export class AiBriefingService {
  async generateBriefing(request: AirspaceSummaryRequest): Promise<string> {
    const {
      tracks,
      userCity,
      userCoords,
      activeAlerts = [],
      alertsStatus,
      firmsHotspotsCount = 0
    } = request;

    const osintReports = tracks.filter(
      (t) => t.dataCategory === "osint_message" || t.evidenceFamilies?.includes("osint")
    );
    const sensorTracks = tracks.filter(
      (t) => t.dataCategory !== "osint_message" && !t.evidenceFamilies?.includes("osint")
    );
    const uavs = osintReports.filter((t) => t.type === "uav" || t.type === "fpv");
    const missiles = osintReports.filter((t) => t.type === "munition");
    const bombs = osintReports.filter((t) => t.type === "bomb");
    const unconfirmed = osintReports.filter((t) => t.type === "unknown");
    const total = tracks.length;

    const topSectors = [...osintReports]
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      .slice(0, 6);

    const topAdsb = [...sensorTracks]
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
      .slice(0, 4);

    let nearestThreat: { label: string; model: string; distKm: number; dirUk: string } | null = null;
    if (userCoords && Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lon)) {
      const threatPool = osintReports.length > 0 ? osintReports : [];
      for (const t of threatPool) {
        const distKm = haversineMeters(userCoords.lat, userCoords.lon, t.lat, t.lon) / 1000;
        if (!nearestThreat || distKm < nearestThreat.distKm) {
          const bearing = bearingDegrees(userCoords.lat, userCoords.lon, t.lat, t.lon);
          nearestThreat = {
            label: extractSectorLabel(t),
            model: extractCleanModel(t),
            distKm: Math.round(distKm),
            dirUk: compassDirectionUk(bearing)
          };
        }
      }
    }

    // Truthful deterministic summary (also used as zero-hallucination fallback when no LLM key is set)
    const defaultSummary = (): string => {
      const timeStr = new Date().toLocaleTimeString("uk-UA", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Kyiv"
      });

      const parts: string[] = [
        `📊 *Оперативне зведення повітряної обстановки (Eye Radar · ${timeStr} Київ)*`,
        ""
      ];

      // 1. Official sirens
      if (activeAlerts.length > 0) {
        const listed = activeAlerts.slice(0, 8).join(", ");
        const extra = activeAlerts.length > 8 ? ` (+${activeAlerts.length - 8})` : "";
        parts.push(`🚨 *Офіційні повітряні тривоги (${activeAlerts.length}):* ${listed}${extra}`);
      } else if (alertsStatus === "stale" || alertsStatus === "unavailable") {
        parts.push(`🟠 *Офіційні тривоги:* статус джерела оновлюється (${alertsStatus}).`);
      } else {
        parts.push(`🟢 *Офіційні повітряні тривоги:* активних обласних тривог не зафіксовано.`);
      }

      // 2. Quantitative breakdown
      parts.push(
        `• Загалом активних записів: *${total}*`,
        `• Сектори ППО / ДСНС (OSINT): *${osintReports.length}* (підтв. БпЛА: ${uavs.length}, Ракети: ${missiles.length}, КАБ/УМПК: ${bombs.length}, тривоги без уточнення типу: ${unconfirmed.length})`,
        `• Фізичні сенсори та транспондери (ADS-B / приватні): *${sensorTracks.length}*`
      );

      if (firmsHotspotsCount > 0) {
        parts.push(`• Супутникові термоточки NASA FIRMS VIIRS (24 год): *${firmsHotspotsCount}*`);
      }

      // 3. Top classified threat sectors (no fabricated speeds/altitudes)
      if (topSectors.length > 0) {
        parts.push("", `🎯 *Ключові активні сектори (ймовірнісна оцінка):*`);
        for (const s of topSectors) {
          const pct = Math.round((s.confidence ?? 0.5) * 100);
          const sectorName = extractSectorLabel(s);
          const modelLabel = extractCleanModel(s);
          const uncertKm = s.uncertaintyRadius ? ` ±${(s.uncertaintyRadius / 1000).toFixed(0)} км` : "";
          parts.push(`  – ${sectorName}: *${modelLabel}* (${pct}%${uncertKm})`);
        }
      }

      // 4. Physical ADS-B contacts (strictly measured parameters)
      if (topAdsb.length > 0) {
        parts.push("", `✈️ *Фізичні спостереження ADS-B:*`);
        for (const a of topAdsb) {
          const id = a.callsign || a.id;
          const modelLabel = a.model || "Військовий борт";
          const altPart = a.measuredAltitude !== undefined ? `, висота ${Math.round(a.measuredAltitude)} м` : "";
          const spdPart = a.measuredSpeed !== undefined ? `, ${Math.round(a.measuredSpeed * 3.6)} км/год` : "";
          parts.push(`  – ${id} (${modelLabel}${altPart}${spdPart})`);
        }
      }

      // 5. User proximity
      if (userCity || nearestThreat) {
        parts.push("");
        if (userCity) {
          parts.push(`📍 *Зона моніторингу:* ${userCity}`);
        }
        if (nearestThreat) {
          const riskTag =
            nearestThreat.distKm <= 35 ? "⚠️ *БЛИЗЬКА ЗАГРОЗА*" : nearestThreat.distKm <= 80 ? "🟠 *Середня дистанція*" : "ℹ️";
          parts.push(
            `${riskTag} Найближчий сектор загрози: *${nearestThreat.label}* (${nearestThreat.model}) — ~${nearestThreat.distKm} км (${nearestThreat.dirUk})`
          );
        }
      }

      // 6. Safety recommendation
      parts.push("");
      if (missiles.length > 0 || bombs.length > 0) {
        parts.push(
          `⚠️ *Підвищена небезпека:* У зведеннях зафіксовано ракетні або авіабомбові (КАБ) загрози. Перебувайте в укритті до офіційного відбою.`
        );
      } else if (uavs.length > 0 || activeAlerts.length > 0) {
        parts.push(
          `⚠️ *Рекомендація:* Фіксується активність БпЛА та/або повітряна тривога. Тримайтеся подалі від вікон та дотримуйтеся правила двох стін.`
        );
      } else {
        parts.push(`🟢 *Статус:* Критичних загроз у зведеннях зараз не виявлено. Продовжуємо цілодобовий моніторинг.`);
      }

      return parts.join("\n");
    };

    const apiKey = env.openrouterApiKey || env.groqApiKey || env.openaiApiKey;
    if (!apiKey) {
      return defaultSummary();
    }

    const trackDetails = tracks
      .slice(0, 12)
      .map((t, i) => {
        const cat = t.dataCategory === "osint_message" ? "текстове повідомлення ППО/OSINT" : "фізичний сенсор ADS-B";
        const spd = t.measuredSpeed !== undefined ? `${Math.round(t.measuredSpeed * 3.6)} км/год` : "швидкість невідома";
        const alt = t.measuredAltitude !== undefined ? `${Math.round(t.measuredAltitude)} м` : "висота невідома";
        const hdg = t.measuredHeading !== undefined ? `курс ${Math.round(t.measuredHeading)}°` : "курс невідомий";
        const conf = `${Math.round((t.confidence ?? 0.5) * 100)}%`;
        const sector = extractSectorLabel(t);
        return `Запис ${i + 1} [${cat}]: ${t.model || t.type} (ймовірність ${conf}), ${sector}, ${spd}, ${alt}, ${hdg}`;
      })
      .join("\n");

    const systemPrompt =
      "Ти — аналітик цивільного інформування Eye Radar України. На основі фактичних даних (строго розділяючи офіційні тривоги, байєсівські сектори OSINT та фізичні спостереження ADS-B) дай коротке, спокійне оперативне зведення українською мовою. НІКОЛИ не вигадуй висоту, швидкість, аеродроми, підрозділи чи застарілу назву 'Shahed-136', якщо їх немає у вхідних даних. До 150 слів.";

    const userPrompt = [
      `Офіційні обласні тривоги (${activeAlerts.length}): ${activeAlerts.join(", ") || "немає"}`,
      `Усього записів: ${total} (БпЛА: ${uavs.length}, Ракети: ${missiles.length}, КАБ: ${bombs.length}, ADS-B: ${sensorTracks.length}, FIRMS: ${firmsHotspotsCount})`,
      trackDetails || "Активні треки відсутні.",
      userCity ? `Локація користувача: ${userCity}` : "",
      nearestThreat ? `Найближча загроза: ${nearestThreat.label} (${nearestThreat.model}), ~${nearestThreat.distKm} км (${nearestThreat.dirUk})` : "",
      "Склади стисле правдиве зведення з рекомендаціями для цивільних."
    ]
      .filter(Boolean)
      .join("\n");

    try {
      const endpoint = env.openrouterApiKey
        ? "https://openrouter.ai/api/v1/chat/completions"
        : env.groqApiKey
        ? "https://api.groq.com/openai/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";

      const model = env.openrouterApiKey
        ? "meta-llama/llama-3.3-70b-instruct:free"
        : env.groqApiKey
        ? "qwen/qwen3.6-27b"
        : "gpt-4o-mini";

      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://eye-radar.ua",
          "X-Title": "Eye-Radar"
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          max_tokens: 380,
          temperature: 0.25
        }),
        signal: AbortSignal.timeout(6000)
      });

      if (!response.ok) {
        return defaultSummary();
      }

      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const reply = data.choices?.[0]?.message?.content?.trim();
      return reply || defaultSummary();
    } catch {
      return defaultSummary();
    }
  }
}
