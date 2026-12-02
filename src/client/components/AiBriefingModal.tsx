import { useCallback, useEffect, useState } from "react";

interface AiBriefingModalProps {
  isOpen: boolean;
  onClose: () => void;
  cityName?: string;
  userCoords?: { lat: number; lon: number } | null;
}

export const AiBriefingModal = ({ isOpen, onClose, cityName, userCoords }: AiBriefingModalProps) => {
  const [loading, setLoading] = useState(false);
  const [briefing, setBriefing] = useState<string>("");

  const loadBriefing = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (cityName) params.set("city", cityName);
      if (userCoords && Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lon)) {
        params.set("lat", userCoords.lat.toFixed(4));
        params.set("lon", userCoords.lon.toFixed(4));
      }
      const query = params.toString() ? `?${params.toString()}` : "";

      let res: Response | null = null;
      try {
        const localRes = await fetch(`/api/briefing${query}`, { signal: AbortSignal.timeout(7000) });
        if (localRes.ok) res = localRes;
      } catch {
        // fallback below
      }
      if (!res) {
        res = await fetch(`https://eye-radar.onrender.com/api/briefing${query}`, {
          signal: AbortSignal.timeout(8000)
        });
      }
      if (!res.ok) throw new Error("Failed to load");
      const data = (await res.json()) as { briefing: string };
      setBriefing(data.briefing);
    } catch {
      setBriefing("⚠️ Не вдалося отримати онлайн AI-зведення. Слідкуйте за картою та офіційними джерелами сповіщень.");
    } finally {
      setLoading(false);
    }
  }, [cityName, userCoords]);

  useEffect(() => {
    if (!isOpen) return;
    void loadBriefing();
  }, [isOpen, loadBriefing]);

  if (!isOpen) return null;

  return (
    <div className="briefing-overlay" onClick={onClose}>
      <div className="briefing-card" onClick={(e) => e.stopPropagation()}>
        <div className="briefing-header">
          <div className="briefing-title">
            <span className="briefing-icon">🤖</span>
            <span>ТАКТИЧНЕ AI-ЗВЕДЕННЯ</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="briefing-close"
              onClick={() => void loadBriefing()}
              disabled={loading}
              title="Оновити зведення"
              aria-label="Оновити зведення"
            >
              🔄
            </button>
            <button type="button" className="briefing-close" onClick={onClose}>✕</button>
          </div>
        </div>

        <div className="briefing-body">
          {loading ? (
            <div className="briefing-loading">
              <span className="radar-spinner"></span>
              <span>Штучний інтелект аналізує повітряну обстановку...</span>
            </div>
          ) : (
            <div className="briefing-text">
              {briefing.split("\n").map((line, idx) => (
                <p key={idx} className={line.startsWith("⚠️") || line.startsWith("🚨") ? "alert-line" : ""}>
                  {line.replace(/\*/g, "")}
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="briefing-footer">
          <button className="briefing-action-btn" onClick={onClose}>
            ЗРОЗУМІЛО / НА КАРТУ
          </button>
        </div>
      </div>
    </div>
  );
};
