import React, { useState } from "react";
import { fetchWithTimeout } from "../lib/compatFetch";

interface SupportDeveloperModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string;
}

const STARS_PRESETS = [25, 50, 100, 250] as const;

export const SupportDeveloperModal: React.FC<SupportDeveloperModalProps> = ({
  isOpen,
  onClose,
  userId
}) => {
  const [selectedAmount, setSelectedAmount] = useState<number>(50);
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: "ok" | "info" | "err"; text: string } | null>(null);
  const [fallbackInvoiceUrl, setFallbackInvoiceUrl] = useState<string | null>(null);

  if (!isOpen) return null;

  const handlePayWithStars = async () => {
    setSubmitting(true);
    setStatusMessage(null);
    setFallbackInvoiceUrl(null);

    const parsedUid = userId ? Number.parseInt(userId, 10) : NaN;
    const payload = {
      amountStars: selectedAmount,
      ...(Number.isFinite(parsedUid) && parsedUid > 0 ? { userId: parsedUid } : {})
    };

    try {
      let res: Response | null = null;
      try {
        const localRes = await fetchWithTimeout("/api/payments/stars/invoice", 7_000, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (localRes.ok || localRes.status < 500) res = localRes;
      } catch {}

      if (!res) {
        res = await fetchWithTimeout("https://eye-radar.onrender.com/api/payments/stars/invoice", 8_000, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        invoiceUrl?: string;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.invoiceUrl) {
        throw new Error(data.error || "Не вдалося сформувати платіжний рахунок Telegram Stars.");
      }

      const tgApp = window.Telegram?.WebApp as any;
      const canOpenNativeInvoice =
        typeof tgApp?.openInvoice === "function" &&
        (typeof tgApp.isVersionAtLeast !== "function" || tgApp.isVersionAtLeast("6.1"));
      if (canOpenNativeInvoice) {
        tgApp.openInvoice(data.invoiceUrl, (invoiceStatus: string) => {
          setSubmitting(false);
          if (invoiceStatus === "paid") {
            setStatusMessage({
              kind: "ok",
              text: `Дякуємо! Підтримку у ${selectedAmount} Telegram Stars успішно зараховано.`
            });
          } else if (invoiceStatus === "cancelled") {
            setStatusMessage({
              kind: "info",
              text: "Оплату скасовано. Доступ до всіх функцій сервісу залишається безкоштовним."
            });
          } else {
            setStatusMessage({
              kind: "err",
              text: "Платіж не завершено. За потреби спробуйте ще раз."
            });
          }
        });
        return;
      }

      setFallbackInvoiceUrl(data.invoiceUrl);
      window.open(data.invoiceUrl, "_blank", "noopener,noreferrer");
      setStatusMessage({
        kind: "info",
        text: "Рахунок відкрито у Telegram. Завершіть оплату у вікні @AppEye_bot."
      });
    } catch (err) {
      setStatusMessage({
        kind: "err",
        text: err instanceof Error ? err.message : "Помилка з'єднання із сервером платежів."
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="support-modal-overlay" onClick={onClose}>
      <div className="support-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="support-modal-header">
          <div className="support-modal-title">
            <span aria-hidden="true">⭐</span>
            <strong>ПІДТРИМАТИ РОЗРОБНИКА</strong>
          </div>
          <button type="button" className="tactical-menu-close" onClick={onClose} aria-label="Закрити">
            ✕
          </button>
        </div>

        <p className="support-modal-desc">
          Добровільний внесок через офіційну систему <strong>Telegram Stars</strong> допомагає оплачувати
          сервери моніторингу, карти та безперервне оповіщення. Усі функції EYE RADAR завжди безкоштовні.
        </p>

        <div className="support-stars-grid">
          {STARS_PRESETS.map((amount) => (
            <button
              key={amount}
              type="button"
              className={`support-star-chip ${selectedAmount === amount ? "selected" : ""}`}
              onClick={() => setSelectedAmount(amount)}
            >
              ⭐ {amount}
            </button>
          ))}
        </div>

        {statusMessage && (
          <div className={`support-status-box status-${statusMessage.kind}`}>
            <div>{statusMessage.text}</div>
            {fallbackInvoiceUrl && (
              <a
                href={fallbackInvoiceUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: "inline-block",
                  marginTop: 6,
                  color: "#fde047",
                  textDecoration: "underline",
                  fontWeight: 600
                }}
              >
                Відкрити рахунок у Telegram →
              </a>
            )}
          </div>
        )}

        <div className="support-modal-actions">
          <button
            type="button"
            className="tactical-primary-btn"
            disabled={submitting}
            onClick={() => void handlePayWithStars()}
          >
            {submitting
              ? "⏳ Підготовка рахунку Telegram Stars..."
              : `⭐ Підтримати на ${selectedAmount} Stars`}
          </button>
        </div>
      </div>
    </div>
  );
};
