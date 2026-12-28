import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { TrackPacket } from "../hooks/useWsRadar";
import type { TrustedLocation } from "../location/useTrustedLocation";
import { bearingDegrees, haversineMeters } from "../lib/geo";
import { findNearestLandmark, predictDestinationLandmark } from "../lib/landmarks";
import {
  formatTruthfulCoords,
  getAltitudeAnalysis,
  getHeadingVectorDescription,
  getTargetDisplayMeta
} from "../lib/targetSpecs";
import {
  getPacketEpistemicState,
  inspectPacketTruthfulness,
  type EpistemicState
} from "../lib/uiTruthfulnessGuard";
const TrackInspectorModal = lazy(() =>
  import("./TrackInspectorModal").then((m) => ({ default: m.TrackInspectorModal }))
);
import { TacticalIcon } from "./TacticalIcon";
import { fetchWithTimeout } from "../lib/compatFetch";

interface TargetCardProps {
  packet: TrackPacket;
  location: TrustedLocation | null;
  onClose: () => void;
  onFollowTarget?: (id: string) => void;
  onZoomTarget?: (lat: number, lon: number) => void;
}

interface LiveDiagnosticSnippet {
  provenanceStr?: string;
  source?: string;
  sourceFamily?: string;
  observedAt?: number;
  lifecycle?: string;
  measuredSpeed?: number;
  measuredAltitude?: number;
  measuredHeading?: number;
  evidence?: string[];
  sourcesList?: string[];
}

function formatUncertainty(meters?: number): string {
  if (!meters || !Number.isFinite(meters)) return "Невідомо";
  if (meters >= 1000) return `±${(meters / 1000).toFixed(1)} км`;
  return `±${Math.round(meters)} м`;
}

function formatAge(timestampMs: number): string {
  const sec = Math.max(0, Math.round((Date.now() - timestampMs) / 1000));
  if (sec < 60) return `${sec} сек тому`;
  const min = Math.floor(sec / 60);
  return `${min} хв тому`;
}

function formatEpistemicBadge(state: EpistemicState): string {
  switch (state) {
    case "confirmed":
      return "ПІДТВЕРДЖЕНО ДЖЕРЕЛОМ";
    case "unverified":
      return "НЕПЕРЕВІРЕНЕ ПОВІДОМЛЕННЯ";
    case "unknown_state":
      return "ТИП ЦІЛІ НЕВІДОМИЙ (СИРЕНА)";
  }
}

export const TargetCard = ({
  packet,
  location,
  onClose,
  onFollowTarget,
  onZoomTarget
}: TargetCardProps) => {
  const [showInspector, setShowInspector] = useState(false);
  const [copied, setCopied] = useState(false);
  const [liveDiag, setLiveDiag] = useState<LiveDiagnosticSnippet | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const [
    id,
    type,
    lat,
    lon,
    heading,
    speed,
    timestamp,
    confidence,
    uncertaintyRadius,
    ,
    altitude,
    packetModel,
    packetCallsign
  ] = packet;

  useEffect(() => {
    let cancelled = false;
    setLiveDiag(null);
    if (id.startsWith("firms-")) {
      return () => {
        cancelled = true;
      };
    }
    const diagPath = `/api/tracks/${encodeURIComponent(id)}/diagnostic`;
    let diagInFlight = false;
    const loadDiag = () => {
      if (diagInFlight) return;
      diagInFlight = true;
      fetchWithTimeout(diagPath, 5000)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((diag) => {
          if (cancelled || !diag) return;
          const latest = Array.isArray(diag.provenanceChain) ? diag.provenanceChain[0] : null;
          const sourcesList = Array.isArray(diag.provenanceChain)
            ? Array.from(new Set(diag.provenanceChain.map((p: any) => String(p?.source || "")).filter(Boolean)))
            : undefined;
          setLiveDiag({
            provenanceStr: latest?.provenanceStr,
            source: latest?.source,
            sourceFamily: latest?.sourceFamily,
            observedAt: latest?.observedAt,
            lifecycle: diag.lifecycle,
            measuredSpeed: typeof diag.measuredSpeed === "number" ? diag.measuredSpeed : undefined,
            measuredAltitude: typeof diag.measuredAltitude === "number" ? diag.measuredAltitude : undefined,
            measuredHeading: typeof diag.measuredHeading === "number" ? diag.measuredHeading : undefined,
            evidence: Array.isArray(diag.evidence) ? diag.evidence.map(String) : undefined,
            sourcesList: sourcesList as string[] | undefined
          });
        })
        .catch(() => {})
        .finally(() => {
          diagInFlight = false;
        });
    };
    loadDiag();
    const timer = window.setInterval(loadDiag, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [id]);

  const truthCheck = inspectPacketTruthfulness(packet);
  if (!truthCheck.valid) {
    return null;
  }

  const epistemicState = getPacketEpistemicState(packet, liveDiag);
  const stateCssClass =
    epistemicState === "confirmed"
      ? "state-confirmed"
      : epistemicState === "unverified"
      ? "state-unverified"
      : "state-unknown";

  const meta = getTargetDisplayMeta(type, id, packetModel, packetCallsign);
  const isThermal = type === ("thermal" as any) || id.startsWith("firms-");
  const isSensor = meta.dataCategory === "sensor_observation" && !isThermal;
  const isUnverified = meta.dataCategory === "unverified_report";

  // Strictly separate physically measured sensor telemetry (ADS-B) from district/text OSINT notices
  const effectiveSpeedMs = isSensor
    ? (typeof liveDiag?.measuredSpeed === "number" ? liveDiag.measuredSpeed : speed)
    : (typeof liveDiag?.measuredSpeed === "number" ? liveDiag.measuredSpeed : 0);
  const hasMeasuredSpeed = Number.isFinite(effectiveSpeedMs) && effectiveSpeedMs > 0;
  const measuredSpeedKmh = hasMeasuredSpeed ? Math.round(effectiveSpeedMs * 3.6) : null;

  const actualAltM = isSensor
    ? liveDiag?.measuredAltitude ?? (altitude !== undefined && altitude !== null && altitude > 0 ? altitude : null)
    : liveDiag?.measuredAltitude ?? null;
  const altSummary = getAltitudeAnalysis(actualAltM);

  const resolvedHeading =
    typeof liveDiag?.measuredHeading === "number" && Number.isFinite(liveDiag.measuredHeading) && liveDiag.measuredHeading >= 0
      ? liveDiag.measuredHeading
      : typeof heading === "number" && Number.isFinite(heading) && heading >= 0
      ? heading
      : undefined;
  const hasKnownHeading = isSensor
    ? typeof resolvedHeading === "number" && (effectiveSpeedMs > 0 || liveDiag?.measuredHeading !== undefined)
    : typeof resolvedHeading === "number";
  const headingDesc = getHeadingVectorDescription(
    resolvedHeading ?? 0,
    hasKnownHeading
  );

  const nearestLandmark = findNearestLandmark(lat, lon);
  const destinationPrediction =
    isSensor && hasMeasuredSpeed && hasKnownHeading && resolvedHeading !== undefined && effectiveSpeedMs > 5
      ? predictDestinationLandmark(lat, lon, resolvedHeading, effectiveSpeedMs)
      : null;

  let distanceKm: number | null = null;
  let etaMinutes: number | null = null;

  if (location) {
    const distMeters = haversineMeters({ lat, lon }, { lat: location.lat, lon: location.lon });
    distanceKm = Math.round(distMeters / 1000);

    if (isSensor && hasMeasuredSpeed && hasKnownHeading && resolvedHeading !== undefined && effectiveSpeedMs > 5) {
      const bearingToUser = bearingDegrees({ lat, lon }, { lat: location.lat, lon: location.lon });
      const angleDiff = Math.abs(((((resolvedHeading - bearingToUser) % 360) + 540) % 360) - 180);
      if (angleDiff <= 50) {
        const radialSpeed = effectiveSpeedMs * Math.cos((angleDiff * Math.PI) / 180);
        if (radialSpeed > 2) {
          etaMinutes = Math.max(1, Math.round(distMeters / radialSpeed / 60));
        }
      }
    }
  }

  const coordsText = formatTruthfulCoords(lat, lon, meta.dataCategory);

  const handleCopyCoords = () => {
    const spdPart = measuredSpeedKmh !== null ? `${measuredSpeedKmh} км/год` : "швидкість невідома";
    const altPart = altSummary ? `${altSummary.altitudeM} м` : "висота невідома";
    const text = `${meta.modelName} [${meta.dataCategoryBadge}]${packetCallsign ? ` (${packetCallsign})` : ""} | ${coordsText} (${formatUncertainty(uncertaintyRadius)}) | ${spdPart} | ${altPart} | ${nearestLandmark}`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 2000);
      })
      .catch(() => {});
  };

  return (
    <div className="target-card-overlay" onClick={onClose}>
      <div className="target-card target-card-minimal" onClick={(e) => e.stopPropagation()}>
        {/* Header: clear separation of data category + truthful model */}
        <div className="target-card-header">
          <div>
            <div className="target-badge-row">
              <span
                className={`target-category-pill ${
                  isSensor ? "cat-sensor" : isUnverified ? "cat-unverified" : "cat-osint"
                }`}
              >
                {meta.dataCategoryBadge}
              </span>
              {altSummary && (
                <span
                  className="altitude-pill"
                  style={{
                    backgroundColor: `${altSummary.badgeColor}20`,
                    borderColor: altSummary.badgeColor,
                    color: altSummary.badgeColor
                  }}
                >
                  {altSummary.flightLevel} ({altSummary.altitudeM} м)
                </span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <TacticalIcon iconKey={meta.iconKey} size={26} title={meta.categoryLabel} />
              <div>
                <h3 className="target-model-title">{meta.modelName}</h3>
                <span className="target-category-sub">{meta.categoryLabel}</span>
              </div>
            </div>
            <div className="target-id-chip">
              Джерело: {packetCallsign || liveDiag?.source || "Зведення"} • Оновлено: {formatAge(liveDiag?.observedAt ?? timestamp)}
            </div>
          </div>
          <button type="button" className="close-btn" onClick={onClose} title="Закрити картку">
            ✕
          </button>
        </div>

        {/* Live Source Proof (100% empirical text quote or transponder metadata) */}
        <div className={`target-live-provenance-box ${stateCssClass}`}>
          <div className="live-prov-header">
            <span className="live-prov-dot" />
            <span className="live-prov-title">
              {isThermal
                ? "СУПУТНИКОВА ТЕРМОТОЧКА NASA FIRMS (VIIRS)"
                : isSensor
                ? "ФАКТИЧНЕ ДЖЕРЕЛО ТРАНСПОНДЕРА (ADS-B)"
                : epistemicState === "unverified"
                ? "НЕПЕРЕВІРЕНЕ ПОВІДОМЛЕННЯ (ОЧЕВИДЕЦЬ)"
                : epistemicState === "unknown_state"
                ? "АКТИВНА СИРЕНА РАЙОНУ (ТИП ЦІЛІ НЕВІДОМИЙ)"
                : id.startsWith("osint-dsns-")
                ? "ПІДТВЕРДЖЕНА СИРЕНА ТА ЗВЕДЕННЯ ППО"
                : "ОФІЦІЙНЕ ПОВІДОМЛЕННЯ ППО / OSINT"}
            </span>
            <span className={`live-prov-status ${stateCssClass}`}>{formatEpistemicBadge(epistemicState)}</span>
          </div>
          <div className="live-prov-quote">
            {liveDiag?.provenanceStr ||
              (isThermal
                ? `Супутникова інфрачервона фіксація NASA FIRMS VIIRS · похибка ${formatUncertainty(uncertaintyRadius)}`
                : isSensor
                ? `Відкритий ADS-B/MLAT транспондер (${packetCallsign || id})`
                : epistemicState === "unverified"
                ? `Неперевірене повідомлення очевидця · сектор: ${nearestLandmark}`
                : id.startsWith("osint-dsns-")
                ? `Офіційна тривога району ДСНС/ОВА · сектор: ${nearestLandmark}`
                : `Публічне повідомлення моніторингу · сектор: ${nearestLandmark}`)}
            {liveDiag?.sourcesList && liveDiag.sourcesList.length > 1 && (
              <div style={{ marginTop: 4, fontSize: 10.5, color: "#93c5fd" }}>
                Підтверджено джерелами ({liveDiag.sourcesList.length}): {liveDiag.sourcesList.join(", ")}
              </div>
            )}
          </div>
        </div>

        {/* Location & Vector */}
        <div className="target-card-location-box">
          <div className="location-row">
            <div>
              <strong className="location-title">{nearestLandmark}</strong>
              <div className="location-coords">
                {isSensor ? "Координати" : "Орієнтовна зона"}: <span>{coordsText}</span> • Похибка:{" "}
                <span>{formatUncertainty(uncertaintyRadius)}</span>
              </div>
            </div>
          </div>

          <div className="vector-row">
            <div>
              <span className="vector-text">
                {isThermal
                  ? "Напрямок: Наземна теплова точка (не рухається)"
                  : hasKnownHeading
                  ? isSensor
                    ? headingDesc.forwardSummary
                    : liveDiag?.evidence?.includes("inferred_frontline_approach")
                    ? `Орієнтовний вектор підльоту (з лінії фронту): ${headingDesc.forwardSummary}`
                    : liveDiag?.evidence?.includes("heading_dominant_mode_conflict")
                    ? `Напрямок за більшістю джерел (є розбіжність курсу): ${headingDesc.forwardSummary}`
                    : `Напрямок за зведенням: ${headingDesc.forwardSummary}`
                  : isSensor
                    ? "Транспондер ADS-B активний (вектор оновлюється)"
                    : "Районна фіксація за зведенням ППО/OSINT"}
              </span>
              {destinationPrediction && (
                <div className="destination-predicted">
                  Орієнтовний напрямок: <strong>{destinationPrediction.destinationName}</strong> (~{destinationPrediction.distanceKm} км)
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Strictly Factual Telemetry Grid (Only genuinely known facts) */}
        <div className="target-card-grid">
          {measuredSpeedKmh !== null && measuredSpeedKmh > 0 && (
            <div className="metric">
              <span className="label">Швидкість</span>
              <span className="value highlight">{`${measuredSpeedKmh} км/год`}</span>
              <span className="sub-value">{isSensor ? "Транспондер ADS-B" : "Оцінка / зведення"}</span>
            </div>
          )}

          {altSummary && (
            <div className="metric">
              <span className="label">Висота польоту</span>
              <span className="value highlight">{`${altSummary.altitudeM} м`}</span>
              <span className="sub-value">{`${altSummary.flightLevel} • ${altSummary.bandLabel}`}</span>
            </div>
          )}

          {distanceKm !== null && (
            <div className="metric">
              <span className="label">До вашої позиції</span>
              <span className="value">{`${distanceKm} км`}</span>
              <span className="sub-value">
                {distanceKm < 35 ? "У ближньому радіусі" : "Поза ближнім радіусом"}
              </span>
            </div>
          )}

          <div className="metric">
            <span className="label">Точність позиції</span>
            <span className="value">{formatUncertainty(uncertaintyRadius)}</span>
            <span className="sub-value">
              {confidence
                ? isThermal
                  ? `Впевненість VIIRS: ${Math.round(confidence * 100)}%`
                  : isSensor
                  ? `Сенсор ADS-B: ${Math.round(confidence * 100)}%`
                  : `Байєсівська оцінка: ${Math.round(confidence * 100)}%`
                : "Оцінка джерела"}
            </span>
          </div>
        </div>

        {/* Reference Type Profile (explicitly non-measured hardware differences: Geran-4 vs Geran-5, missiles, decoys) */}
        {meta.referenceProfileUk && (
          <div className="target-safety-note" style={{ marginBottom: 8, background: "rgba(15, 23, 42, 0.72)", borderColor: "rgba(56, 189, 248, 0.28)" }}>
            <div style={{ fontWeight: 700, fontSize: 12, color: "#e2e8f0", marginBottom: 3 }}>
              📋 {meta.referenceProfileUk.title}
            </div>
            <div style={{ fontSize: 11.5, color: "#cbd5e1", lineHeight: 1.38 }}>
              {meta.referenceProfileUk.summary}
            </div>
            <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>
              Довідка класу: {meta.referenceProfileUk.typicalSpeedUk} · {meta.referenceProfileUk.warheadOrRoleUk}
            </div>
          </div>
        )}

        {/* Concise Civil Safety Guidance */}
        <div className="target-safety-note">
          <span>ℹ️ {meta.safetyNote}</span>
          {etaMinutes !== null && etaMinutes < 25 && (
            <strong className="safety-eta-warn">
              {" "}Орієнтовний підліт за вектором: ~{etaMinutes} хв — перейдіть в укриття.
            </strong>
          )}
        </div>

        {/* Progressive-Disclosure Action Controls */}
        <div className="target-card-actions">
          {onFollowTarget && (
            <button
              type="button"
              className="action-btn-follow"
              onClick={() => {
                onFollowTarget(id);
                onClose();
              }}
            >
              Супроводжувати
            </button>
          )}
          {onZoomTarget && (
            <button
              type="button"
              className="action-btn-zoom"
              onClick={() => {
                onZoomTarget(lat, lon);
                onClose();
              }}
            >
              Наблизити
            </button>
          )}
          <button type="button" className="action-btn-copy" onClick={handleCopyCoords}>
            {copied ? "✓ Скопійовано" : "Копіювати"}
          </button>
          <button
            type="button"
            className="action-btn-zoom"
            style={{ gridColumn: "span 2", borderColor: "#38bdf8", color: "#38bdf8", background: "rgba(2, 132, 199, 0.16)" }}
            onClick={() => setShowInspector(true)}
            title="Переглянути повну історію джерел та технічну діагностику"
          >
            Джерела та деталі
          </button>
        </div>
      </div>

      {showInspector && (
        <Suspense fallback={null}>
          <TrackInspectorModal targetId={id} onClose={() => setShowInspector(false)} />
        </Suspense>
      )}
    </div>
  );
};
