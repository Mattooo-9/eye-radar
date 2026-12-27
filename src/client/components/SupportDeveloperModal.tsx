import React, { useEffect, useRef, useState } from "react";
import { fetchWithTimeout } from "../lib/compatFetch";

interface SupportDeveloperModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string;
}

export const SupportDeveloperModal: React.FC<SupportDeveloperModalProps> = ({
  isOpen,
  onClose,
  userId
}) => {
  const [customInput, setCustomInput] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: "ok" | "info" | "err"; text: string } | null>(null);
  const [fallbackInvoiceUrl, setFallbackInvoiceUrl] = useState<string | null>(null);
  const [communityStats, setCommunityStats] = useState<{
    totalTransactions: number;
    totalStars: number;
  } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const loadInfo = async () => {
      try {
        let res = await fetchWithTimeout("/api/payments/stars/info", 5_000).catch(() => null);
        if (!res || !res.ok) {
          res = await fetchWithTimeout("https://eye-radar.onrender.com/api/payments/stars/info", 6_000).catch(
            () => null
          );
        }
        if (!res || !res.ok || cancelled) return;
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          totalTransactions?: number;
          totalStars?: number;
        } | null;
        if (!cancelled && data?.ok) {
          setCommunityStats({
            totalTransactions: Number(data.totalTransactions ?? 0),
            totalStars: Number(data.totalStars ?? 0)
          });
        }
      } catch {}
    };
    void loadInfo();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const rawCustom = customInput.trim();
  const parsedCustom = /^\d+$/.test(rawCustom) ? Number.parseInt(rawCustom, 10) : NaN;
  const effectiveAmount = parsedCustom;
  const isAmountValid =
    Number.isFinite(effectiveAmount) && effectiveAmount >= 1 && effectiveAmount <= 2500;

  const handlePayWithStars = async () => {
    if (!isAmountValid) {
      setStatusMessage({
        kind: "err",
        text: "Вкажіть цілу кількість зірок від 1 до 2500 ⭐."
      });
      return;
    }

    const amountToSend = Math.trunc(effectiveAmount);
    setSubmitting(true);
    setStatusMessage(null);
    setFallbackInvoiceUrl(null);

    const parsedUid = userId ? Number.parseInt(userId, 10) : NaN;
    const payload = {
      amountStars: amountToSend,
      ...(Number.isFinite(parsedUid) && parsedUid > 0 ? { userId: parsedUid } : {})
    };

    const initData = window.Telegram?.WebApp?.initData;
    const reqHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      ...(initData ? { "X-Telegram-Init-Data": initData } : {})
    };
    let awaitInvoiceCallback = false;

    try {
      let res: Response | null = null;
      try {
        const localRes = await fetchWithTimeout("/api/payments/stars/invoice", 7_000, {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify(payload)
        });
        if (localRes.ok || localRes.status < 500) res = localRes;
      } catch {}

      if (!res) {
        res = await fetchWithTimeout("https://eye-radar.onrender.com/api/payments/stars/invoice", 8_000, {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify(payload)
        });
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        invoiceUrl?: string;
        error?: string;
      };
      if (!mountedRef.current) return;

      if (!res.ok || !data.ok || !data.invoiceUrl) {
        throw new Error(data.error || "Не вдалося сформувати платіжний рахунок Telegram Stars.");
      }

      const tgApp = window.Telegram?.WebApp as any;
      const canOpenNativeInvoice =
        typeof tgApp?.openInvoice === "function" &&
        (typeof tgApp.isVersionAtLeast !== "function" || tgApp.isVersionAtLeast("6.1"));
      if (canOpenNativeInvoice) {
        awaitInvoiceCallback = true;
        tgApp.openInvoice(data.invoiceUrl, (invoiceStatus: string) => {
          if (!mountedRef.current) return;
          setSubmitting(false);
          if (invoiceStatus === "paid") {
            setStatusMessage({
              kind: "ok",
              text: `Дякуємо! Підтримку у ${amountToSend} Telegram Stars успішно зараховано.`
            });
            setCommunityStats((prev) => ({
              totalTransactions: (prev?.totalTransactions ?? 0) + 1,
              totalStars: (prev?.totalStars ?? 0) + amountToSend
            }));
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
      if (typeof tgApp?.openTelegramLink === "function") {
        tgApp.openTelegramLink(data.invoiceUrl);
      } else {
        window.open(data.invoiceUrl, "_blank", "noopener,noreferrer");
      }
      setStatusMessage({
        kind: "info",
        text: "Рахунок відкрито у Telegram. Завершіть оплату у вікні @AppEye_bot."
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setStatusMessage({
        kind: "err",
        text: err instanceof Error ? err.message : "Помилка з'єднання із сервером платежів."
      });
    } finally {
      if (!awaitInvoiceCallback && mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="support-modal-overlay" onClick={onClose}>
      <div className="support-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="support-modal-header">
          <div className="support-modal-title">
            <span aria-hidden="true">⭐</span>
            <strong>ПІДТРИМАТИ РОЗРОБНИКІВ</strong>
          </div>
          <button type="button" className="tactical-menu-close" onClick={onClose} aria-label="Закрити">
            ✕
          </button>
        </div>

        <p className="support-modal-desc">
          Добровільний внесок через офіційну систему <strong>Telegram Stars</strong> допомагає оплачувати
          сервери моніторингу, карти та безперервне оповіщення. Усі функції EYE RADAR завжди безкоштовні.
        </p>

        <div className="support-transparency-pill">
          {communityStats && communityStats.totalTransactions > 0
            ? `Спільнота вже підтримала: ${communityStats.totalTransactions} внесків (${communityStats.totalStars} ⭐) · 100% на баланс @AppEye_bot`
            : "100% зірок надходить напряму на офіційний баланс @AppEye_bot для підтримки проєкту."}
        </div>

        <div className="support-custom-row">
          <label htmlFor="support-custom-stars" className="support-custom-label">
            Довільна сума підтримки (від 1 ⭐):
          </label>
          <input
            id="support-custom-stars"
            type="number"
            min={1}
            max={2500}
            step={1}
            inputMode="numeric"
            className="support-custom-input"
            placeholder="Введіть суму на ваш розсуд (напр. 10)"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
          />
          <div style={{ fontSize: "11px", color: "#94a3b8", marginTop: "6px" }}>
            Без жодних шаблонів і нав&apos;язування — ви самі вирішуєте, чи підтримувати та на яку суму.
          </div>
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
            disabled={submitting || !isAmountValid}
            onClick={() => void handlePayWithStars()}
          >
            {submitting
              ? "⏳ Підготовка рахунку Telegram Stars..."
              : isAmountValid
                ? `⭐ Підтримати на ${Math.trunc(effectiveAmount)} ⭐`
                : "⭐ Вкажіть довільну суму (від 1 ⭐)"}
          </button>
        </div>
      </div>
    </div>
  );
};
