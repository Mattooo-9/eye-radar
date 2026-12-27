import { useEffect, useRef, useState } from "react";
import type { TrustedLocation } from "../location/useTrustedLocation";

interface CitizenReportModalProps {
  isOpen: boolean;
  location: TrustedLocation | null;
  trustScore?: number;
  onClose: () => void;
}

type ReportCategory =
  | "uav_sound"
  | "munition_visual"
  | "ground_explosion_impact"
  | "explosion"
  | "visual";
type DirectionType = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

export const CitizenReportModal = ({
  isOpen,
  location,
  trustScore,
  onClose
}: CitizenReportModalProps) => {
  const [category, setCategory] = useState<ReportCategory>("uav_sound");
  const [direction, setDirection] = useState<DirectionType>("S");
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const triggerHaptic = (_style: "light" | "medium" | "heavy" = "light") => {
    // Haptic feedback disabled per user requirement
  };

  const handleSubmit = async () => {
    if (!location) {
      setErrorMsg("Спочатку вкажіть свою локацію (щоб не передавати хибні координати).");
      return;
    }
    triggerHaptic("heavy");
    setSubmitting(true);
    setErrorMsg(null);

    const lat = location.lat;
    const lon = location.lon;

    try {
      const res = await fetch("/api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: category,
          lat,
          lon,
          direction,
          comment: comment.trim() || undefined
        })
      });

      if (!res.ok) {
        throw new Error("Сервер не зміг зберегти рапорт");
      }

      setSuccess(true);

      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setSuccess(false);
        setSubmitting(false);
        setComment("");
        onClose();
      }, 1500);
    } catch (err: any) {
      setErrorMsg(err?.message || "Помилка передачі даних. Перевірте з'єднання.");
      setSubmitting(false);
    }
  };

  return (
    <div className="report-modal-overlay" onClick={onClose}>
      <div className="report-modal-card" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="report-modal-header">
          <div className="report-title-group">
            <span className="report-header-icon">📢</span>
            <div>
              <h2 className="report-title">РАПОРТ СИТУАЦІЙНОЇ ОБІЗНАНОСТІ</h2>
              <span className="report-subtitle">
                Добровільне повідомлення очевидця про повітряну ціль
              </span>
            </div>
          </div>
          <button
            type="button"
            className="report-close-btn"
            onClick={onClose}
            aria-label="Закрити вікно рапорту"
            title="Закрити"
          >
            ✕
          </button>
        </div>

        {/* Success State Overlay */}
        {success ? (
          <div className="report-success-state">
            <div className="success-icon-pulsar">✓</div>
            <h3 className="success-title">РАПОРТ ПРИЙНЯТО!</h3>
            <p className="success-desc">
              Повідомлення додано як неперевірене спостереження очевидця (після фільтру безпеки).
            </p>
          </div>
        ) : (
          <div className="report-body">
            {/* Category selection */}
            <div className="report-section">
              <label className="section-label">1. Оберіть тип спостереження:</label>
              <div className="category-grid">
                <button
                  type="button"
                  className={`category-card ${category === "uav_sound" ? "active" : ""}`}
                  onClick={() => {
                    triggerHaptic();
                    setCategory("uav_sound");
                  }}
                >
                  <span className="cat-icon">🔊</span>
                  <div className="cat-info">
                    <strong className="cat-name">Звук «мопеда»</strong>
                    <span className="cat-sub">Двигун ударного БпЛА / розвідник</span>
                  </div>
                </button>

                <button
                  type="button"
                  className={`category-card ${category === "munition_visual" ? "active" : ""}`}
                  onClick={() => {
                    triggerHaptic();
                    setCategory("munition_visual");
                  }}
                >
                  <span className="cat-icon">🚀</span>
                  <div className="cat-info">
                    <strong className="cat-name">Ракета / Свист</strong>
                    <span className="cat-sub">Реактивний низьковисотний звук</span>
                  </div>
                </button>

                <button
                  type="button"
                  className={`category-card ${category === "ground_explosion_impact" ? "active" : ""}`}
                  onClick={() => {
                    triggerHaptic();
                    setCategory("ground_explosion_impact");
                  }}
                >
                  <span className="cat-icon">💥</span>
                  <div className="cat-info">
                    <strong className="cat-name">Вибух / Приліт</strong>
                    <span className="cat-sub">Детонація боєприпасу, влучання на місцевості</span>
                  </div>
                </button>

                <button
                  type="button"
                  className={`category-card ${category === "visual" ? "active" : ""}`}
                  onClick={() => {
                    triggerHaptic();
                    setCategory("visual");
                  }}
                >
                  <span className="cat-icon">👁️</span>
                  <div className="cat-info">
                    <strong className="cat-name">Візуальний контакт</strong>
                    <span className="cat-sub">Пряме спостереження силуету в небі</span>
                  </div>
                </button>
              </div>
            </div>

            {/* Direction Selector */}
            <div className="report-section">
              <label className="section-label">2. Напрямок руху цілі (компас):</label>
              <div className="direction-pills-grid">
                {(
                  [
                    ["N", "⬆️ Північ"],
                    ["NE", "↗️ Пн-Сх"],
                    ["E", "➡️ Схід"],
                    ["SE", "↘️ Пд-Сх"],
                    ["S", "⬇️ Південь"],
                    ["SW", "↙️ Пд-Зх"],
                    ["W", "⬅️ Захід"],
                    ["NW", "↖️ Пн-Зх"]
                  ] as const
                ).map(([dirKey, label]) => (
                  <button
                    key={dirKey}
                    type="button"
                    className={`direction-pill ${direction === dirKey ? "active" : ""}`}
                    onClick={() => {
                      triggerHaptic();
                      setDirection(dirKey);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Location & Trust */}
            <div className="report-location-badge">
              <span className="loc-badge-icon">📍</span>
              <div className="loc-badge-text">
                <strong>
                  {location
                    ? `${location.lat.toFixed(4)}°N, ${location.lon.toFixed(4)}°E`
                    : "Локацію ще не вибрано"}
                </strong>
                <span className="loc-trust">
                  {location && typeof trustScore === "number"
                    ? `Вибрана точка спостерігача • Довіра ${trustScore}%`
                    : "Оберіть локацію в налаштуваннях перед відправкою"}
                </span>
              </div>
            </div>

            {/* Optional Comment */}
            <div className="report-section">
              <label className="section-label">3. Додаткова інформація (орієнтири):</label>
              <input
                type="text"
                className="report-input"
                placeholder="Наприклад: летить низько вздовж русла річки..."
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={140}
              />
            </div>

            {errorMsg && <div className="report-error-msg">⚠️ {errorMsg}</div>}

            {/* Submit Button */}
            <div className="report-footer">
              <button
                type="button"
                className="report-submit-btn"
                disabled={submitting}
                onClick={handleSubmit}
              >
                {submitting ? "⏳ Надсилання..." : "📢 НАДІСЛАТИ ПОВІДОМЛЕННЯ"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
