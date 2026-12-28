import React, { useMemo, useState } from "react";
import type { TrackPacket } from "../hooks/useWsRadar";
import type { TrustedLocation } from "../location/useTrustedLocation";
import { haversineMeters } from "../lib/geo";
import { findNearestLandmark } from "../lib/landmarks";
import { classifyClientDataCategory } from "../lib/targetSpecs";
import {
  filterTruthfulDisplayPackets,
  getPacketEpistemicState,
  type EpistemicState
} from "../lib/uiTruthfulnessGuard";
import { TacticalIcon } from "./TacticalIcon";
import { getTacticalIconMeta, resolveTargetIconKey } from "../lib/tacticalSvgIcons";

interface LiveThreatDrawerProps {
  packets: TrackPacket[];
  location: TrustedLocation | null;
  selectedTargetId?: string | null;
  onSelectTarget: (packet: TrackPacket) => void;
  onFitAll: () => void;
  activeAlerts?: string[];
  missileThreatOblasts?: string[];
}

const TYPE_PRIORITY: Record<string, number> = {
  munition: 0,
  bomb: 1,
  uav: 2,
  fpv: 3,
  aircraft: 4,
  helicopter: 5,
  unknown: 6
};

const TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  munition: { label: "РАКЕТА", cls: "type-munition" },
  bomb: { label: "КАБ", cls: "type-bomb" },
  uav: { label: "БПЛА", cls: "type-uav" },
  fpv: { label: "FPV", cls: "type-fpv" },
  aircraft: { label: "ADS-B", cls: "type-aircraft" },
  helicopter: { label: "ГЕЛІК", cls: "type-helo" },
  unknown: { label: "НЕВІД.", cls: "type-unknown" }
};

function compassArrow(heading: number): string {
  const dirs = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];
  const idx = Math.round((((heading % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function formatRadius(meters?: number): string {
  if (!meters || !Number.isFinite(meters)) return "";
  return meters >= 1000 ? `±${(meters / 1000).toFixed(0)} км` : `±${Math.round(meters)} м`;
}

export const LiveThreatDrawer: React.FC<LiveThreatDrawerProps> = ({
  packets,
  location,
  selectedTargetId,
  onSelectTarget,
  onFitAll,
  activeAlerts = [],
  missileThreatOblasts = []
}) => {
  const [expanded, setExpanded] = useState(false);

  const enriched = useMemo(() => {
    return filterTruthfulDisplayPackets(packets)
      .map((packet) => {
        const [id, type, lat, lon, heading, speed, , , uncertaintyRadius, , altitude, model, callsign] = packet;
        const dataCategory = classifyClientDataCategory(id, callsign);
        const epistemicState: EpistemicState = getPacketEpistemicState(packet);
        const isSensor = dataCategory === "sensor_observation";
        const speedKmh = isSensor && speed > 0 ? Math.round(speed * 3.6) : null;
        const altM = isSensor && typeof altitude === "number" && altitude > 0 ? Math.round(altitude) : null;
        const hasVector =
          typeof heading === "number" &&
          Number.isFinite(heading) &&
          heading >= 0 &&
          (isSensor ? speed > 0 : true);
        const landmark = findNearestLandmark(lat, lon);
        const shortPlace = landmark.replace(/^~?\d+\s*км\s+[^\s]+\s+(від\s+)?/i, "").split("(")[0].trim();

        const distKm = location
          ? Math.round(haversineMeters({ lat, lon }, { lat: location.lat, lon: location.lon }) / 1000)
          : null;

        return {
          packet,
          id,
          type,
          dataCategory,
          epistemicState,
          isSensor,
          heading: hasVector ? Math.round(((heading % 360) + 360) % 360) : -1,
          hasVector,
          speedKmh,
          altM,
          uncertaintyStr: formatRadius(uncertaintyRadius),
          model:
            model ||
            (type === "uav"
              ? "БпЛА (тип не уточнено)"
              : type === "munition"
              ? "Ракета"
              : type === "bomb"
              ? "КАБ"
              : type === "fpv"
              ? "FPV-дрон"
              : type === "helicopter"
              ? "Гелікоптер"
              : type === "aircraft"
              ? "Повітряне судно"
              : "Повітряна тривога (тип не підтверджено)"),
          callsign: callsign || "",
          shortPlace: shortPlace || landmark,
          distKm
        };
      })
      .sort((a, b) => {
        const pa = TYPE_PRIORITY[a.type] ?? 9;
        const pb = TYPE_PRIORITY[b.type] ?? 9;
        if (pa !== pb) return pa - pb;
        if (a.distKm !== null && b.distKm !== null) return a.distKm - b.distKm;
        return a.model.localeCompare(b.model);
      });
  }, [packets, location]);

  const confirmedOsintItems = useMemo(
    () => enriched.filter((e) => e.dataCategory === "osint_message" && e.epistemicState === "confirmed"),
    [enriched]
  );
  const unknownSirenItems = useMemo(
    () => enriched.filter((e) => e.dataCategory === "osint_message" && e.epistemicState === "unknown_state"),
    [enriched]
  );
  const unverifiedItems = useMemo(() => enriched.filter((e) => e.dataCategory === "unverified_report"), [enriched]);
  const sensorItems = useMemo(() => enriched.filter((e) => e.dataCategory === "sensor_observation"), [enriched]);

  const countsText = useMemo(() => {
    const parts: string[] = [];
    if (confirmedOsintItems.length > 0) parts.push(`${confirmedOsintItems.length} ППО`);
    if (unknownSirenItems.length > 0) parts.push(`${unknownSirenItems.length} сирен`);
    if (unverifiedItems.length > 0) parts.push(`${unverifiedItems.length} очев.`);
    if (sensorItems.length > 0) parts.push(`${sensorItems.length} ADS-B`);
    return parts.join(" · ");
  }, [confirmedOsintItems.length, unknownSirenItems.length, unverifiedItems.length, sensorItems.length]);

  const renderRow = (item: (typeof enriched)[number]) => {
    const baseBadge = TYPE_BADGE[item.type] ?? TYPE_BADGE.unknown;
    const iconKey = resolveTargetIconKey(item.type, item.model);
    const iconMeta = getTacticalIconMeta(iconKey);
    const isGeran5Named = /геран[ьі]?\s*[_-]?\s*5(?!\d)|geran\s*[_-]?\s*5(?!\d)/i.test(item.model);
    const isDecoyNamed = /гербер|пароді|імітат/i.test(item.model);
    const isMolniyaNamed = /молні|молния|molniya/i.test(item.model);
    const isLancetNamed = /ланцет|lancet/i.test(item.model);
    const badge = isGeran5Named
      ? { label: "ГЕРАНЬ-5", cls: "type-uav" }
      : iconKey === "uav_geran5"
      ? { label: "РЕАКТ.", cls: "type-uav" }
      : isDecoyNamed
      ? { label: "ІМІТ.", cls: "type-unknown" }
      : isMolniyaNamed
      ? { label: "МОЛНІЯ", cls: "type-uav" }
      : isLancetNamed
      ? { label: "ЛАНЦЕТ", cls: "type-uav" }
      : iconKey === "missile_aeroballistic" || iconKey === "missile_ballistic" || iconKey === "missile_cruise" || iconKey === "uav_jet" || iconKey === "uav_recon"
      ? { label: iconMeta.shortBadgeUk, cls: iconKey === "uav_recon" ? "type-bomb" : iconKey.startsWith("missile") ? "type-munition" : "type-uav" }
      : baseBadge;
    const isSelected = selectedTargetId === item.id;
    return (
      <button
        key={item.id}
        type="button"
        className={`live-threat-row ${isSelected ? "selected" : ""} ${!item.isSensor ? "combat" : ""}`}
        onClick={() => {
          onSelectTarget(item.packet);
          setExpanded(false);
        }}
      >
        <div className="threat-row-top">
          <TacticalIcon iconKey={iconKey} size={18} title={iconMeta.labelUk} />
          <span className={`threat-type-pill ${badge.cls}`}>{badge.label}</span>
          <span className="threat-row-model">{item.model}</span>
          <span className="threat-row-speed">
            {item.isSensor && item.speedKmh !== null
              ? `${item.hasVector ? `${compassArrow(item.heading)} ` : ""}${item.speedKmh} км/год${item.altM ? ` · ${item.altM} м` : ""}`
              : item.hasVector
              ? `${compassArrow(item.heading)} ${item.heading}°${item.uncertaintyStr ? ` · ${item.uncertaintyStr}` : ""}`
              : item.uncertaintyStr || "Невідомо"}
          </span>
        </div>
        <div className="threat-row-bottom">
          <span className="threat-row-place">📍 {item.shortPlace}</span>
          <span className="threat-row-meta">
            {item.distKm !== null ? <span>{item.distKm} км</span> : null}
            {item.callsign ? <span className="threat-src-tag">{item.callsign}</span> : null}
          </span>
        </div>
      </button>
    );
  };

  return (
    <div className={`live-threat-dock ${expanded ? "is-expanded" : ""}`}>
      {expanded && (
        <div className="live-threat-panel">
          <div className="live-threat-panel-header">
            <div className="live-threat-panel-title">
              <span className={`threat-pulse-dot ${confirmedOsintItems.length > 0 ? "danger" : "calm"}`} />
              <strong>АКТИВНІ ЗАПИСИ ({enriched.length})</strong>
            </div>
            <div className="live-threat-panel-actions">
              {enriched.length > 0 && (
                <button
                  type="button"
                  className="threat-mini-btn"
                  onClick={() => {
                    onFitAll();
                    setExpanded(false);
                  }}
                >
                  Огляд
                </button>
              )}
              <button
                type="button"
                className="threat-mini-btn"
                onClick={() => setExpanded(false)}
                aria-label="Згорнути"
              >
                ✕
              </button>
            </div>
          </div>

          {missileThreatOblasts.length > 0 && confirmedOsintItems.every((i) => i.type !== "munition") && (
            <div className="missile-unconfirmed-card">
              <TacticalIcon iconKey="warning_missile_unconfirmed" size={20} />
              <div className="missile-unconfirmed-text">
                <strong>Ракетна небезпека (координати не підтверджено)</strong>
                <span>{missileThreatOblasts.slice(0, 4).join(", ")}</span>
              </div>
            </div>
          )}

          {enriched.length === 0 && missileThreatOblasts.length === 0 ? (
            <div className="live-threat-empty">
              Активних повідомлень ППО та військових бортів зараз немає. Система продовжує моніторинг у реальному часі.
            </div>
          ) : (
            <div className="live-threat-list">
              {confirmedOsintItems.length > 0 && (
                <>
                  <div className="threat-group-label">Підтверджені повітряні цілі (ПС ЗСУ / ОВА) ({confirmedOsintItems.length})</div>
                  {confirmedOsintItems.map(renderRow)}
                </>
              )}
              {unknownSirenItems.length > 0 && (
                <>
                  <div className="threat-group-label">Активні сирени районів (тип цілі невідомий) ({unknownSirenItems.length})</div>
                  {unknownSirenItems.map(renderRow)}
                </>
              )}
              {unverifiedItems.length > 0 && (
                <>
                  <div className="threat-group-label">Неперевірені повідомлення очевидців ({unverifiedItems.length})</div>
                  {unverifiedItems.map(renderRow)}
                </>
              )}
              {sensorItems.length > 0 && (
                <>
                  <div className="threat-group-label">Спостереження сенсорів (ADS-B) ({sensorItems.length})</div>
                  {sensorItems.map(renderRow)}
                </>
              )}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className={`live-threat-pill ${confirmedOsintItems.length > 0 || unknownSirenItems.length > 0 || activeAlerts.length > 0 ? "has-combat" : "calm"}`}
        onClick={() => {
          setExpanded((prev) => !prev);
        }}
        title="Відкрити розділений список підтверджених цілей, невідомих сирен, очевидців та сенсорів ADS-B"
      >
        <span className={`threat-pulse-dot ${confirmedOsintItems.length > 0 || unknownSirenItems.length > 0 || activeAlerts.length > 0 ? "danger" : "calm"}`} />
        <span className="live-threat-pill-main">
          {enriched.length > 0
            ? `ЦІЛІ: ${enriched.length}`
            : activeAlerts.length > 0
            ? `ТРИВОГА: ${activeAlerts.length} ОБЛ.`
            : "ТРИВОГ НЕМАЄ"}
        </span>
        {countsText && <span className="live-threat-pill-sub">{countsText}</span>}
        <span className="live-threat-pill-chevron">{expanded ? "▼" : "▲"}</span>
      </button>
    </div>
  );
};
