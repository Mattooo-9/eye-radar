import { useEffect, useState } from "react";

interface ProvenanceEntry {
  source: string;
  sourceFamily: string;
  observedAt: number;
  receivedAt: number;
  processedAt: number;
  latencyMs: number;
  confidence: number;
  evidence: string[];
  provenanceStr?: string;
  isSynthetic?: boolean;
}

interface TrackDiagnosticData {
  id: string;
  lifecycle: string;
  hitsCount: number;
  firstSeen: number;
  lastMeasurementTime: number;
  ageSec: number;
  isSynthetic: boolean;
  classification: {
    type: string;
    model?: string;
    propulsion?: string;
    confidence: number;
    evidence: string[];
    evidenceFamilies: string[];
  };
  kinematics: {
    estimated: {
      lat: number;
      lon: number;
      speedKmh: number;
      speedMs: number;
      heading: number;
      altitudeM?: number;
    };
    measured: {
      lat?: number;
      lon?: number;
      speedKmh?: number | null;
      altitudeM?: number;
      heading?: number;
      deltaFromEstimatedMeters?: number | null;
    };
    uncertaintyRadiusMeters?: number;
  };
  filter: {
    filterAvailable?: boolean;
    immActiveModel: "CV" | "CT";
    cvProbability: number;
    ctProbability: number;
    covLat?: number;
    covLon?: number;
    lastMahalanobisDistance?: number;
  };
  measuredHistory: Array<[lat: number, lon: number, timestamp: number]>;
  provenanceChain: ProvenanceEntry[];
  failoverActive?: boolean;
}

interface TrackInspectorModalProps {
  targetId: string;
  onClose: () => void;
}

function formatElapsedUk(seconds?: number): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "Невідомо";
  const s = Math.round(seconds);
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m} хв ${remS} с` : `${m} хв`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h} год ${remM} хв` : `${h} год`;
}

export const TrackInspectorModal = ({ targetId, onClose }: TrackInspectorModalProps) => {
  const [data, setData] = useState<TrackDiagnosticData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    setData(null);
    setError(null);
    setLoading(true);

    const isTextualTarget = targetId.startsWith("osint-") || targetId.startsWith("citizen-") || targetId.startsWith("alert-");

    const fetchDiagnostic = async () => {
      if (inFlight) return;
      inFlight = true;
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 9_000) : null;
      try {
        const res = await fetch(`/api/tracks/${encodeURIComponent(targetId)}/diagnostic`, ctrl ? { signal: ctrl.signal } : undefined);
        if (!res.ok) {
          throw new Error(`Діагностика треку недоступна (HTTP ${res.status})`);
        }
        const json = (await res.json()) as TrackDiagnosticData;
        if (active) {
          setData(json);
          setError(null);
          setLoading(false);
        }
      } catch (err) {
        if (active) {
          const isAbort = err instanceof Error && err.name === "AbortError";
          setError(
            isAbort
              ? "Перевищено час очікування діагностики — повторюємо спробу…"
              : err instanceof Error
              ? err.message
              : String(err)
          );
          setLoading(false);
        }
      } finally {
        if (timer) clearTimeout(timer);
        inFlight = false;
      }
    };

    void fetchDiagnostic();
    const interval = setInterval(fetchDiagnostic, isTextualTarget ? 8000 : 2500);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [targetId]);

  return (
    <div
      className="target-card-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Діагностика треку"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="target-card target-card-extended diagnostic-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "600px", maxHeight: "85vh", overflowY: "auto" }}
      >
        <div className="target-card-header">
          <div>
            <div className="target-badge-row">
              <span className="target-badge" style={{ background: "#0284c7" }}>
                🔬 ДІАГНОСТИКА ТРЕКУ
              </span>
              <span
                className="altitude-pill"
                style={{
                  background: data?.lifecycle === "CONFIRMED" ? "rgba(16, 185, 129, 0.2)" : "rgba(245, 158, 11, 0.2)",
                  color: data?.lifecycle === "CONFIRMED" ? "#34d399" : "#fbbf24",
                  borderColor: data?.lifecycle === "CONFIRMED" ? "#10b981" : "#f59e0b"
                }}
              >
                {data?.lifecycle === "CONFIRMED"
                  ? "ПІДТВЕРДЖЕНО"
                  : data?.lifecycle === "UNVERIFIED_OSINT_CONSENSUS"
                  ? "КОНСЕНСУС OSINT"
                  : data?.lifecycle === "COASTING"
                  ? "ІНЕРЦІЙНИЙ ХІД"
                  : data?.lifecycle === "STALE"
                  ? "ЗАСТАРІЛИЙ"
                  : "СУПРОВІД"}
              </span>
            </div>
            <h3 className="target-model-title">{data?.classification?.model ?? targetId}</h3>
            <span className="target-category-sub">
              ID: {targetId} • Вік треку: {formatElapsedUk(data?.ageSec)} • Замірів: {typeof data?.hitsCount === "number" ? data.hitsCount : "Невідомо"}
            </span>
          </div>
          <button type="button" className="close-btn" onClick={onClose} aria-label="Закрити діагностику" title="Закрити">✕</button>
        </div>

        {loading && <div style={{ padding: "24px", textAlign: "center", color: "#94a3b8" }}>Завантаження телеметрії...</div>}
        {error && !data && <div style={{ padding: "24px", textAlign: "center", color: "#f87171" }}>{error}</div>}
        {error && data && (
          <div style={{ marginTop: "8px", padding: "6px 10px", borderRadius: "6px", fontSize: "10.5px", color: "#fde68a", background: "rgba(217, 119, 6, 0.16)" }}>
            ⚠️ {error}
          </div>
        )}

        {data && data.kinematics && (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px", marginTop: "12px" }}>
            {/* Kinematic Measurement vs Estimation */}
            <div style={{ background: "rgba(15, 23, 42, 0.7)", border: "1px solid rgba(56, 189, 248, 0.2)", borderRadius: "8px", padding: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 800, color: "#38bdf8", marginBottom: "8px", textTransform: "uppercase" }}>
                📐 Виміряні дані (Сенсор) та Оцінка фільтра
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "11px" }}>
                <div>
                  <span style={{ color: "#94a3b8" }}>Позиція (Оцінена):</span>
                  <div style={{ color: "#f8fafc", fontWeight: 700 }}>
                    {typeof data.kinematics.estimated?.lat === "number" && typeof data.kinematics.estimated?.lon === "number"
                      ? targetId.startsWith("osint-") || targetId.startsWith("citizen-")
                        ? `~${data.kinematics.estimated.lat.toFixed(2)}°, ~${data.kinematics.estimated.lon.toFixed(2)}°`
                        : `${data.kinematics.estimated.lat.toFixed(5)}°, ${data.kinematics.estimated.lon.toFixed(5)}°`
                      : "Невідомо"}
                  </div>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Сенсор (Виміряно):</span>
                  <div style={{ color: "#38bdf8", fontWeight: 700 }}>
                    {typeof data.kinematics.measured?.lat === "number" && typeof data.kinematics.measured?.lon === "number"
                      ? targetId.startsWith("osint-") || targetId.startsWith("citizen-")
                        ? `~${data.kinematics.measured.lat.toFixed(2)}°, ~${data.kinematics.measured.lon.toFixed(2)}°`
                        : `${data.kinematics.measured.lat.toFixed(5)}°, ${data.kinematics.measured.lon.toFixed(5)}°`
                      : "—"}
                  </div>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Швидкість:</span>
                  <div style={{ color: "#f8fafc", fontWeight: 700 }}>
                    {typeof data.kinematics.measured?.speedKmh === "number" && data.kinematics.measured.speedKmh > 0
                      ? `${data.kinematics.measured.speedKmh} км/год (сенсор)`
                      : "Невідомо"}
                  </div>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Невизначеність (σ):</span>
                  <div style={{ color: "#f8fafc", fontWeight: 700 }}>
                    {typeof data.kinematics.uncertaintyRadiusMeters === "number"
                      ? `±${Math.round(data.kinematics.uncertaintyRadiusMeters)} м`
                      : "Невідомо"}
                    {typeof data.kinematics.measured?.deltaFromEstimatedMeters === "number" &&
                      ` (дельта: ${Math.round(data.kinematics.measured.deltaFromEstimatedMeters)} м)`}
                  </div>
                </div>
              </div>
            </div>

            {/* IMM Filter Mode Probabilities */}
            <div style={{ background: "rgba(15, 23, 42, 0.7)", border: "1px solid rgba(56, 189, 248, 0.2)", borderRadius: "8px", padding: "12px" }}>
              {data.filter && data.filter.filterAvailable !== false ? (
                <>
                  <div style={{ fontSize: "11px", fontWeight: 800, color: "#38bdf8", marginBottom: "8px", textTransform: "uppercase" }}>
                    🔄 IMM-Фільтр кінематики (Активна модель: {data.filter.immActiveModel})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10.5px", color: "#cbd5e1" }}>
                        <span>Рівномірний прямолінійний політ (CV):</span>
                        <strong>{Math.round(data.filter.cvProbability * 100)}%</strong>
                      </div>
                      <div style={{ height: "4px", background: "rgba(255,255,255,0.1)", borderRadius: "2px", overflow: "hidden", marginTop: "2px" }}>
                        <div style={{ width: `${data.filter.cvProbability * 100}%`, height: "100%", background: "#38bdf8" }} />
                      </div>
                    </div>

                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10.5px", color: "#cbd5e1" }}>
                        <span>Маневр / Розворот (CT):</span>
                        <strong>{Math.round(data.filter.ctProbability * 100)}%</strong>
                      </div>
                      <div style={{ height: "4px", background: "rgba(255,255,255,0.1)", borderRadius: "2px", overflow: "hidden", marginTop: "2px" }}>
                        <div style={{ width: `${data.filter.ctProbability * 100}%`, height: "100%", background: "#f59e0b" }} />
                      </div>
                    </div>

                    {data.filter.lastMahalanobisDistance !== undefined && (
                      <div style={{ fontSize: "10.5px", color: "#94a3b8", marginTop: "4px" }}>
                        Відстань Махаланобіса (Gating): <strong style={{ color: "#38bdf8" }}>{data.filter.lastMahalanobisDistance.toFixed(2)}</strong> (поріг χ²: 9.21)
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div style={{ fontSize: "11px", color: "#cbd5e1", lineHeight: 1.4 }}>
                  <strong style={{ color: "#38bdf8" }}>ℹ️ Резервний HTTP-контур (консенсус):</strong>{" "}
                  координати, курс і невизначеність об’єднано напряму з незалежних джерел (Huber IRLS + inverse-variance + circular-mean + Noisy-OR). Стан IMM-фільтра недоступний, доки основний WebSocket-воркер у паузі.
                </div>
              )}
            </div>

            {/* Provenance Chain */}
            <div style={{ background: "rgba(15, 23, 42, 0.7)", border: "1px solid rgba(56, 189, 248, 0.2)", borderRadius: "8px", padding: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 800, color: "#38bdf8", marginBottom: "8px", textTransform: "uppercase" }}>
                🔗 Ланцюг походження (Provenance Chain · {(data.provenanceChain ?? []).length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "180px", overflowY: "auto" }}>
                {(data.provenanceChain ?? []).map((entry, idx) => {
                  const timeStr = new Date(entry.observedAt).toLocaleTimeString("uk-UA", { hour12: false });
                  return (
                    <div
                      key={idx}
                      style={{
                        background: "rgba(30, 41, 59, 0.6)",
                        padding: "6px 8px",
                        borderRadius: "5px",
                        fontSize: "10px",
                        borderLeft: "2px solid #38bdf8"
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", color: "#f8fafc", fontWeight: 700 }}>
                        <span>Джерело: {entry.source} ({entry.sourceFamily})</span>
                        <span style={{ color: "#94a3b8" }}>{timeStr} • Лаг: {formatElapsedUk((entry.latencyMs || 0) / 1000)}</span>
                      </div>
                      {entry.provenanceStr && (
                        <div style={{ color: "#e2e8f0", marginTop: "2px", lineHeight: 1.3 }}>
                          «{entry.provenanceStr}»
                        </div>
                      )}
                      {Array.isArray(entry.evidence) && entry.evidence.length > 0 && (
                        <div style={{ color: "#94a3b8", marginTop: "2px" }}>
                          Ознаки: {entry.evidence.join(", ")}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
