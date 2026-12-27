import { useCallback, useEffect, useState } from "react";
import { fetchWithTimeout } from "../lib/compatFetch";

interface AiBriefingModalProps {
  isOpen: boolean;
  onClose: () => void;
  cityName?: string;
  userLat?: number;
  userLon?: number;
}

export const AiBriefingModal = ({ isOpen, onClose, cityName, userLat, userLon }: AiBriefingModalProps) => {
  const [loading, setLoading] = useState(false);
  const [briefing, setBriefing] = useState<string>("");

  const loadBriefing = useCallback(async (isCancelled: () => boolean = () => false) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (cityName) params.set("city", cityName);
      if (typeof userLat === "number" && typeof userLon === "number" && Number.isFinite(userLat) && Number.isFinite(userLon)) {
        params.set("lat", userLat.toFixed(4));
        params.set("lon", userLon.toFixed(4));
      }
      const query = params.toString() ? `?${params.toString()}` : "";

      let res: Response | null = null;
      try {
        const localRes = await fetchWithTimeout(`/api/briefing${query}`, 7000);
        if (localRes.ok) res = localRes;
      } catch {
        // fallback below
      }
      if (!res || !res.ok) {
        res = await fetchWithTimeout(`https://eye-radar.onrender.com/api/briefing${query}`, 8000);
      }
      if (!res.ok) throw new Error("Failed to load");
      const data = (await res.json()) as { briefing: string };
      if (!isCancelled()) setBriefing(data.briefing);
    } catch {
      if (!isCancelled()) {
        setBriefing("⚠️ Не вдалося отримати онлайн AI-зведення. Слідкуйте за картою та офіційними джерелами сповіщень.");
      }
    } finally {
      if (!isCancelled()) setLoading(false);
    }
  }, [cityName, userLat, userLon]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void loadBriefing(() => cancelled);
    return () => {
      cancelled = true;
    };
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
