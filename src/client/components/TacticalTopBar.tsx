import React from "react";
import type { AlertFeedStatus } from "../types";
import { TacticalIcon } from "./TacticalIcon";

interface TacticalTopBarProps {
  threatCount: number;
  totalTracksCount?: number;
  activeAlertsCount: number;
  missileThreatCount?: number;
  alertStatus?: AlertFeedStatus;
  alertsUpdatedAt?: number | null;
  uncertaintyCount?: number;
  connectionState?: "idle" | "connecting" | "open" | "closed";
  dataMode?: "ws" | "failover" | "syncing";
  lastSyncAt?: number;
  onOpenMenu: () => void;
  onOpenReport: () => void;
  onOpenAlerts: () => void;
  onOpenSupport?: () => void;
}

const formatShortTime = (ts: number | null | undefined): string => {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
};

export const TacticalTopBar: React.FC<TacticalTopBarProps> = ({
  threatCount,
  totalTracksCount,
  activeAlertsCount,
  missileThreatCount = 0,
  alertStatus = "unavailable",
  alertsUpdatedAt = null,
  uncertaintyCount: _uncertaintyCount = 0,
  connectionState = "open",
  dataMode = "ws",
  lastSyncAt = 0,
  onOpenMenu,
  onOpenReport,
  onOpenAlerts,
  onOpenSupport
}) => {
  const isLiveWs = connectionState === "open";
  const isFailoverLive = !isLiveWs && dataMode === "failover" && lastSyncAt > 0 && Date.now() - lastSyncAt < 35_000;
  const timeLabel = formatShortTime(alertsUpdatedAt);

  return (
    <header className="tactical-top-bar">
      <button
        type="button"
        className="top-bar-left"
        onClick={onOpenMenu}
        aria-label="Відкрити тактичне меню EYE RADAR"
        title="Натисніть для відкриття тактичного меню"
      >
        <span className="top-bar-avatar-wrap" aria-hidden="true">
          <img src="/avatar.jpg" alt="" className="top-bar-avatar" />
        </span>
        <div className="top-bar-brand">
          <span className="brand-text">EYE RADAR</span>
          <span className={`live-status-pill ${isLiveWs || isFailoverLive ? "ws-open" : "ws-sync"}`}>
            <span className="live-dot" />
            <span className="live-text">{isLiveWs ? "ОНЛАЙН" : isFailoverLive ? "РЕЗЕРВ" : "ЗВ'ЯЗОК"}</span>
          </span>
        </div>
      </button>

      <div className="top-bar-center">
        {alertStatus === "unavailable" ? (
          <button
            type="button"
            className="top-bar-alert-pill alert-stale"
            onClick={onOpenAlerts}
            title="Немає зв'язку з джерелом тривог — поточний стан невідомий (це НЕ відбій)"
          >
            <span className="alert-pill-text">
              ⚠ ТРИВОГИ: НЕВІДОМО <span className="alert-pill-chevron">▼</span>
            </span>
          </button>
        ) : alertStatus === "stale" ? (
          <button
            type="button"
            className="top-bar-alert-pill alert-stale"
            onClick={onOpenAlerts}
            title={`Втрачено зв'язок із джерелом тривог — це НЕ відбій. Останній підтверджений стан${timeLabel ? ` о ${timeLabel}` : ""}.`}
          >
            <span className="alert-pill-text">
              {activeAlertsCount > 0 ? (
                <>⚠ ЗАСТАРІЛО · {activeAlertsCount}<span className="alert-pill-unit"> ОБЛ.</span></>
              ) : (
                "⚠ НЕВІДОМО"
              )}
              <span className="alert-pill-chevron"> ▼</span>
            </span>
          </button>
        ) : activeAlertsCount > 0 ? (
          <button
            type="button"
            className="top-bar-alert-pill"
            onClick={onOpenAlerts}
            title={`${missileThreatCount > 0 ? "Ракетна небезпека та офіційні тривоги" : "Офіційні повітряні тривоги"} (${activeAlertsCount} обл.)${timeLabel ? ` · підтверджено ${timeLabel}` : ""}`}
          >
            <TacticalIcon iconKey={missileThreatCount > 0 ? "warning_missile_unconfirmed" : "warning_air_raid"} size={13} />
            <span className="alert-pill-text">
              {missileThreatCount > 0
                ? <>РАКЕТА · {activeAlertsCount}<span className="alert-pill-unit"> ОБЛ.</span></>
                : <>ТРИВОГА · {activeAlertsCount}<span className="alert-pill-unit"> ОБЛ.</span></>}
            </span>
            <span className="alert-pill-chevron">▼</span>
          </button>
        ) : (
          <button
            type="button"
            className="top-bar-calm-pill"
            onClick={onOpenAlerts}
            title={`Офіційних тривог не оголошено${timeLabel ? ` · підтверджено ${timeLabel}` : ""}`}
          >
            <span className="calm-text">НЕБО СПОКІЙНЕ</span>
          </button>
        )}
      </div>

      <div className="top-bar-right">
        {onOpenSupport && (
          <button
            type="button"
            className="top-bar-support-btn"
            onClick={onOpenSupport}
            aria-label="Підтримати розробників EYE RADAR"
            title="Підтримати розробників EYE RADAR (Telegram Stars)"
          >
            <span aria-hidden="true">⭐</span>
            <span className="support-btn-text">Підтримати</span>
          </button>
        )}

        <button
          type="button"
          className="top-bar-report-btn"
          onClick={onOpenReport}
          title="Подати екстрений рапорт очевидця про звук або проліт цілі"
        >
          <span className="report-text">РАПОРТ</span>
        </button>

        <button
          type="button"
          className="top-bar-menu-btn"
          onClick={onOpenMenu}
          aria-label="Відкрити тактичні опції"
          title="Відкрити тактичні опції, фільтри та налаштування"
        >
          <span className="menu-icon">☰</span>
          <span className="menu-text">ОПЦІЇ</span>
          <span className={`menu-count-badge ${threatCount > 0 ? "has-threats" : ""}`}>
            {threatCount > 0 ? threatCount : (totalTracksCount ?? 0)}
          </span>
          <span className="menu-chevron">▼</span>
        </button>
      </div>
    </header>
  );
};
