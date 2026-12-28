import React, { useEffect, useState } from "react";
import type { Map } from "maplibre-gl";
import type { SolarMode, VisionMode } from "./MapView";
import type { FilterState } from "../types";
import type { TrustedLocation } from "../location/useTrustedLocation";
import type { ImpactEvent, TrackPacket } from "../hooks/useWsRadar";
import { LOCATIONS } from "./CitySelector";
import { TacticalIcon } from "./TacticalIcon";
import { TACTICAL_SVG_ICONS, type TacticalIconKey } from "../lib/tacticalSvgIcons";
import { fetchWithTimeout } from "../lib/compatFetch";
import { isAlertActiveForRegion } from "../lib/locationIntel";

const LEGEND_ICON_KEYS: TacticalIconKey[] = [
  "missile_aeroballistic",
  "missile_ballistic",
  "missile_cruise",
  "uav_geran5",
  "uav_jet",
  "shahed_prop",
  "uav_recon",
  "kab_bomb",
  "fpv_quad",
  "aircraft_fighter",
  "aircraft_awacs",
  "helicopter",
  "unknown_contact",
  "thermal_firms",
  "impact_event"
];

interface TacticalMenuModalProps {
  isOpen: boolean;
  onClose: () => void;
  map: Map | null;
  // Vision & Layers
  visionMode: VisionMode;
  onSelectVision: (mode: VisionMode) => void;
  solarMode?: SolarMode;
  onSelectSolarMode?: (mode: SolarMode) => void;
  showWeather: boolean;
  onToggleWeather: () => void;
  showSatellites: boolean;
  onToggleSatellites: () => void;
  showFrontline?: boolean;
  onToggleFrontline?: () => void;
  showFirms?: boolean;
  onToggleFirms?: () => void;
  showAviation?: boolean;
  onToggleAviation?: () => void;
  showAlerts?: boolean;
  onToggleAlerts?: () => void;
  showUncertainty?: boolean;
  onToggleUncertainty?: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  // Filters & Counts
  filters: FilterState;
  onToggleFilter: (key: keyof FilterState) => void;
  threatOnly: boolean;
  onToggleThreatOnly: () => void;
  uavCount: number;
  munitionCount: number;
  bombCount?: number;
  fpvCount?: number;
  aircraftCount: number;
  heloCount: number;
  totalTrackCount: number;
  onFitAllTargets: () => void;
  // Location
  location: TrustedLocation | null;
  confirmedLocation?: { lat: number; lon: number; name: string; region?: string } | null;
  isManual: boolean;
  isPickingLocation: boolean;
  onTogglePickLocation: () => void;
  onResetGps: () => void;
  onOpenChangeLocation?: () => void;
  onFlyToUser?: () => void;
  onSelectCity: (lat: number, lon: number, name: string, zoom?: number) => void;
  // Impacts & Events
  impacts: ImpactEvent[];
  onFlyToCoord: (lat: number, lon: number) => void;
  // AI Briefing & Report
  onOpenBriefing: () => void;
  onOpenReport: () => void;
  onOpenSupport?: () => void;
  activeAlerts: string[];
  alertStatus?: "fresh" | "stale" | "unavailable";
  alertsUpdatedAt?: number | null;
}

interface LiveSourceDiagnostic {
  name: string;
  state: "LIVE" | "AVAILABLE" | "DEGRADED" | "OFFLINE";
  status: "online" | "available" | "degraded" | "offline";
  configured?: boolean;
  lastAttemptAt?: number;
  lastSuccess: number;
  lastObservedAt: number;
  lastLatencyMs: number;
  lastRecordsCount?: number;
  totalObservations: number;
  activeTracksHelped: number;
  errorCount: number;
  consecutiveErrors?: number;
  statusReason?: string;
  lastError?: string;
}

interface LivePublicFeedDiagnostic {
  id: string;
  label: string;
  status: "live" | "empty" | "error" | "pending";
  httpStatus: number | null;
  lastAttemptAt: number;
  lastSuccessAt: number;
  recordsCount: number;
  lastError: string | null;
}

const SOURCE_LABELS_UK: Record<string, string> = {
  "public.osint": "Державні зведення ППО / ДСНС",
  "alerts.in.ua": "Офіційні повітряні тривоги",
  "adsb.lol": "ADS-B.lol (Військові транспондери)",
  "airplanes.live": "ADSB.fi (Військові транспондери)",
  "deepstate.frontline": "DeepStateMap (Лінія фронту)",
  "opensky.live": "OpenSky Network (ADS-B)",
  "nasa-firms": "NASA FIRMS (Супутник VIIRS)",
  "open-meteo": "Open-Meteo (Вітер / Метео)",
  "sdr.receiver": "Локальний SDR-приймач",
  "ground.sensor": "Акустичні сенсори",
  "satellite.eo_coords": "Супутникова оптика EO",
  "manual": "Рапорти очевидців"
};

const PRIMARY_MONITORED_SOURCES = [
  "public.osint",
  "alerts.in.ua",
  "adsb.lol",
  "airplanes.live",
  "deepstate.frontline",
  "nasa-firms",
  "open-meteo"
];

export const TacticalMenuModal: React.FC<TacticalMenuModalProps> = ({
  isOpen,
  onClose,
  map,
  visionMode,
  onSelectVision,
  solarMode = "auto",
  onSelectSolarMode,
  showWeather,
  onToggleWeather,
  showSatellites,
  onToggleSatellites,
  showFrontline = true,
  onToggleFrontline,
  showFirms = false,
  onToggleFirms,
  showAviation = true,
  onToggleAviation,
  showAlerts = true,
  onToggleAlerts,
  showUncertainty = true,
  onToggleUncertainty,
  soundEnabled,
  onToggleSound,
  filters,
  onToggleFilter,
  threatOnly,
  onToggleThreatOnly,
  uavCount,
  munitionCount,
  bombCount = 0,
  fpvCount = 0,
  aircraftCount,
  heloCount,
  totalTrackCount,
  onFitAllTargets,
  location,
  confirmedLocation,
  isManual,
  isPickingLocation,
  onTogglePickLocation,
  onResetGps,
  onOpenChangeLocation,
  onFlyToUser,
  onSelectCity,
  impacts,
  onFlyToCoord,
  onOpenBriefing,
  onOpenReport,
  onOpenSupport,
  activeAlerts,
  alertStatus = "unavailable",
  alertsUpdatedAt = null
}) => {
  const [activeTab, setActiveTab] = useState<"targets" | "vision" | "layers" | "cities" | "impacts" | "intel">("targets");
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [liveHealth, setLiveHealth] = useState<{
    database?: { ok: boolean; latencyMs?: number; error?: string };
    intelligenceDb?: { connected: boolean; bulletinsStored: number; snapshotsStored: number };
    osintChannels?: { totalChannels: number; respondingChannels: number; activeBulletins: number };
    watchdog?: { memoryMb?: number; uptimeSeconds?: number };
    summary?: { overallHealth?: string; livePositionalSources?: string[]; liveSources?: number; degradedSources?: number; offlineSources?: number };
    sources?: LiveSourceDiagnostic[];
    publicFeeds?: LivePublicFeedDiagnostic[];
  } | null>(null);
  const [osintFeed, setOsintFeed] = useState<
    Array<{
      postRef: string;
      channel: string;
      channelLabel: string;
      text: string;
      publishedAt: number;
      cityName?: string;
      lat?: number;
      lon?: number;
      model?: string;
      targetType?: string;
    }>
  >([]);

  const [diagRefreshNonce, setDiagRefreshNonce] = useState(0);

  useEffect(() => {
    if (!isOpen || activeTab !== "intel") return;
    let cancelled = false;

    const loadDiagnostics = async () => {
      setHealthLoading(true);
      try {
        const fetchWithCloudFallback = async (path: string) => {
          const r = await fetchWithTimeout(path, 5500);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return await r.json();
        };

        const [healthData, feedData] = await Promise.all([
          fetchWithCloudFallback("/health"),
          fetchWithCloudFallback("/api/osint/feed?limit=15").catch(() => null)
        ]);
        if (cancelled) return;
        setLiveHealth(healthData);
        setHealthError(null);
        if (feedData && Array.isArray(feedData.items)) setOsintFeed(feedData.items);
      } catch (err) {
        if (cancelled) return;
        setHealthError(err instanceof Error ? err.message : "Немає зв'язку із сервером діагностики");
      } finally {
        if (!cancelled) setHealthLoading(false);
      }
    };

    void loadDiagnostics();
    const timer = setInterval(loadDiagnostics, 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen, activeTab, diagRefreshNonce]);

  if (!isOpen) return null;

  const formatTimeAgo = (ts: number): string => {
    const diffSec = Math.max(1, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 60) return `${diffSec} сек тому`;
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min} хв тому`;
    return `${Math.floor(min / 60)} год тому`;
  };

  return (
    <div className="tactical-menu-overlay" onClick={onClose}>
      <div className="tactical-menu-card" onClick={(e) => e.stopPropagation()}>
          {/* Header */}
        <div className="tactical-menu-header">
          <div className="tactical-menu-title-row">
            <span className="tactical-menu-badge">EYE RADAR</span>
            <span className="tactical-menu-live-dot" />
            <strong className="tactical-menu-title">ОПЦІЇ ТА УПРАВЛІННЯ</strong>
          </div>
          <button type="button" className="tactical-menu-close" onClick={onClose} aria-label="Закрити">
            ✕
          </button>
        </div>

        {/* Tactical Navigation Tabs */}
        <div className="tactical-menu-nav">
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "targets" ? "active" : ""}`}
            onClick={() => setActiveTab("targets")}
          >
            Цілі ({totalTrackCount})
          </button>
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "vision" ? "active" : ""}`}
            onClick={() => setActiveTab("vision")}
          >
            Оптика
          </button>
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "layers" ? "active" : ""}`}
            onClick={() => setActiveTab("layers")}
          >
            Шари
          </button>
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "cities" ? "active" : ""}`}
            onClick={() => setActiveTab("cities")}
          >
            Міста
          </button>
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "impacts" ? "active" : ""}`}
            onClick={() => setActiveTab("impacts")}
          >
            Події ({impacts.length})
          </button>
          <button
            type="button"
            className={`tactical-nav-item ${activeTab === "intel" ? "active" : ""}`}
            onClick={() => setActiveTab("intel")}
          >
            Джерела
          </button>
        </div>

        {/* Content Container */}
        <div className="tactical-menu-content">
          {/* TAB 1: TARGETS */}
          {activeTab === "targets" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">ФІЛЬТРАЦІЯ ТА СЕЛЕКЦІЯ ПОВІТРЯНИХ ЦІЛЕЙ</div>

              <div className="tactical-filter-grid">
                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.uav ? "active-uav" : "inactive"}`}
                  onClick={() => onToggleFilter("uav")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="shahed_prop" size={18} /></span>
                  <span className="filter-name">БпЛА (Ударні / Реактивні / Розвідка)</span>
                  <span className="filter-count">{uavCount}</span>
                </button>

                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.munition ? "active-munition" : "inactive"}`}
                  onClick={() => onToggleFilter("munition")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="missile_ballistic" size={18} /></span>
                  <span className="filter-name">Крилаті / Балістичні / Аеробал. ракети</span>
                  <span className="filter-count">{munitionCount}</span>
                </button>

                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.bomb ? "active-bomb" : "inactive"}`}
                  onClick={() => onToggleFilter("bomb")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="kab_bomb" size={18} /></span>
                  <span className="filter-name">КАБ (УМПК / Авіабомби)</span>
                  <span className="filter-count">{bombCount}</span>
                </button>

                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.fpv ? "active-fpv" : "inactive"}`}
                  onClick={() => onToggleFilter("fpv")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="fpv_quad" size={18} /></span>
                  <span className="filter-name">FPV-дрони (Ударні)</span>
                  <span className="filter-count">{fpvCount}</span>
                </button>

                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.aircraft ? "active-aircraft" : "inactive"}`}
                  onClick={() => onToggleFilter("aircraft")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="aircraft_fighter" size={18} /></span>
                  <span className="filter-name">Авіація (Борти / ADS-B)</span>
                  <span className="filter-count">{aircraftCount}</span>
                </button>

                <button
                  type="button"
                  className={`tactical-filter-btn ${filters.helicopter ? "active-helo" : "inactive"}`}
                  onClick={() => onToggleFilter("helicopter")}
                >
                  <span className="filter-sym"><TacticalIcon iconKey="helicopter" size={18} /></span>
                  <span className="filter-name">Гелікоптери</span>
                  <span className="filter-count">{heloCount}</span>
                </button>
              </div>

              <div className="tactical-action-box">
                <button
                  type="button"
                  className="tactical-primary-btn"
                  onClick={() => {
                    onFitAllTargets();
                    onClose();
                  }}
                >
                  Сфокусувати всі {totalTrackCount} цілей на карті
                </button>
              </div>

              <details className="tactical-legend-details">
                <summary className="tactical-legend-summary">
                  Легенда піктограм, тривог та джерел
                </summary>
                <div className="tactical-legend-body">
                  <div className="tactical-legend-grid">
                    {LEGEND_ICON_KEYS.map((iconKey) => {
                      const spec = TACTICAL_SVG_ICONS[iconKey];
                      return (
                        <div key={iconKey} className="tactical-legend-item">
                          <TacticalIcon iconKey={iconKey} size={18} title={spec.labelUk} />
                          <span className="tactical-legend-label">{spec.labelUk}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="tactical-legend-subsection">
                    <div className="tactical-legend-row">
                      <span className="tactical-legend-swatch swatch-missile" aria-hidden="true" />
                      <span>
                        <strong>Червоний (#ef4444)</strong> — ракетна небезпека (регіон / непідтверджені координати)
                      </span>
                    </div>
                    <div className="tactical-legend-row">
                      <span className="tactical-legend-swatch swatch-alert" aria-hidden="true" />
                      <span>
                        <strong>Жовтий (#facc15)</strong> — загроза БпЛА або повітряна тривога в області / районі
                      </span>
                    </div>
                  </div>

                  <div className="tactical-legend-badges">
                    <span className="legend-source-badge badge-sensor">Сенсор (ADS-B / VIIRS)</span>
                    <span className="legend-source-badge badge-official">Офіційне зведення (ПС ЗСУ / ДСНС)</span>
                    <span className="legend-source-badge badge-witness">Повідомлення очевидця</span>
                    <span className="legend-source-badge badge-training">Навчальні (вимкнено в робочому режимі)</span>
                  </div>
                </div>
              </details>
            </div>
          )}

          {/* TAB 2: VISION */}
          {activeTab === "vision" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">РЕЖИМИ КАРТОГРАФІЧНОЇ ПІДГРУНТУ</div>

              <div className="vision-cards-grid">
                <div
                  role="button"
                  tabIndex={0}
                  className={`vision-card ${visionMode === "satellite" ? "selected" : ""}`}
                  onClick={() => onSelectVision("satellite")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectVision("satellite");
                    }
                  }}
                >
                  <div className="vision-card-header">
                    <span className="vision-icon">🛰️</span>
                    <strong className="vision-name">Супутник Esri + PMTiles</strong>
                  </div>
                  <div className="vision-desc">
                    Темна супутникова підложка високої контрастності з українською векторною топографією.
                  </div>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  className={`vision-card ${visionMode === "nvg" ? "selected" : ""}`}
                  onClick={() => onSelectVision("nvg")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectVision("nvg");
                    }
                  }}
                >
                  <div className="vision-card-header">
                    <span className="vision-icon">🟢</span>
                    <strong className="vision-name">Нічне бачення</strong>
                  </div>
                  <div className="vision-desc">
                    Тактичний зелений спектр посилення залишкового світла з векторним оверлеєм.
                  </div>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  className={`vision-card ${visionMode === "flir" ? "selected" : ""}`}
                  onClick={() => onSelectVision("flir")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectVision("flir");
                    }
                  }}
                >
                  <div className="vision-card-header">
                    <span className="vision-icon">🔥</span>
                    <strong className="vision-name">Тепловізійний спектр</strong>
                  </div>
                  <div className="vision-desc">
                    Контрастний тепловий спектр для виділення теплових аномалій та цілей.
                  </div>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  className={`vision-card ${visionMode === "tactical" ? "selected" : ""}`}
                  onClick={() => onSelectVision("tactical")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectVision("tactical");
                    }
                  }}
                >
                  <div className="vision-card-header">
                    <span className="vision-icon">🗺️</span>
                    <strong className="vision-name">Темний вектор</strong>
                  </div>
                  <div className="vision-desc">
                    Чиста векторна картографічна сітка без супутникового рельєфу.
                  </div>
                </div>
              </div>

              {onSelectSolarMode && (
                <>
                  <div className="tactical-section-title" style={{ marginTop: 14 }}>
                    ОСВІТЛЕННЯ КАРТИ (ДЕНЬ / НІЧ)
                  </div>
                  <div className="cities-chips-grid">
                    <button
                      type="button"
                      className={`city-chip ${solarMode === "auto" ? "city-chip-alarm" : ""}`}
                      onClick={() => onSelectSolarMode("auto")}
                    >
                      <span className="city-chip-name">🌓 Авто (Реальний час за Сонцем)</span>
                    </button>
                    <button
                      type="button"
                      className={`city-chip ${solarMode === "day" ? "city-chip-alarm" : ""}`}
                      onClick={() => onSelectSolarMode("day")}
                    >
                      <span className="city-chip-name">☀️ День (Денна зйомка)</span>
                    </button>
                    <button
                      type="button"
                      className={`city-chip ${solarMode === "night" ? "city-chip-alarm" : ""}`}
                      onClick={() => onSelectSolarMode("night")}
                    >
                      <span className="city-chip-name">🌙 Ніч (Нічний режим)</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: LAYERS */}
          {activeTab === "layers" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">КАРТОГРАФІЧНІ ШАРИ ТА СПОВІЩЕННЯ</div>

              <div className="tactical-toggle-row">
                <div>
                  <div className="toggle-label-main">🚨 Зони повітряних тривог</div>
                  <div className="toggle-label-sub">Контурне виділення областей з активною повітряною тривогою</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showAlerts}
                  aria-label="Зони повітряних тривог"
                  className={`toggle-switch ${showAlerts ? "on" : "off"}`}
                  onClick={onToggleAlerts}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="tactical-toggle-row">
                <div>
                  <div className="toggle-label-main">📡 Сектори орієнтовного виявлення</div>
                  <div className="toggle-label-sub">Зони орієнтовної локалізації повідомлень з радіусом похибки</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showUncertainty}
                  aria-label="Сектори орієнтовного виявлення"
                  className={`toggle-switch ${showUncertainty ? "on" : "off"}`}
                  onClick={onToggleUncertainty}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="tactical-toggle-row">
                <div>
                  <div className="toggle-label-main">🔥 Теплові аномалії NASA FIRMS</div>
                  <div className="toggle-label-sub">Супутникові термоточки VIIRS та пожежі (деталі за натисканням)</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showFirms}
                  aria-label="Теплові аномалії NASA FIRMS"
                  className={`toggle-switch ${showFirms ? "on" : "off"}`}
                  onClick={onToggleFirms}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="tactical-toggle-row">
                <div>
                  <div className="toggle-label-main">🌦️ Метеорадар опадів</div>
                  <div className="toggle-label-sub">Хмарність, грозові фронти та опади в реальному часі</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showWeather}
                  aria-label="Метеорадар опадів"
                  className={`toggle-switch ${showWeather ? "on" : "off"}`}
                  onClick={onToggleWeather}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="tactical-toggle-row">
                <div>
                  <div className="toggle-label-main">⚔️ Лінія бойового зіткнення</div>
                  <div className="toggle-label-sub">Актуальна лінія фронту та зони DeepStateMap у реальному часі</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showFrontline}
                  aria-label="Лінія бойового зіткнення"
                  className={`toggle-switch ${showFrontline ? "on" : "off"}`}
                  onClick={onToggleFrontline}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              {onOpenSupport && (
                <div className="support-dev-bar">
                  <div className="support-dev-info">
                    <span className="toggle-label-main">Цивільний сервіс оповіщень EYE RADAR</span>
                    <span className="toggle-label-sub">Усі функції безкоштовні · добровільна підтримка проєкту</span>
                  </div>
                  <button
                    type="button"
                    className="support-dev-btn"
                    onClick={() => {
                      onClose();
                      onOpenSupport();
                    }}
                  >
                    ⭐ Підтримати розробників
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: CITIES & MY LOCATION */}
          {activeTab === "cities" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">МОЯ ЗАКРІПЛЕНА ЛОКАЦІЯ</div>

              <div className="gps-control-card">
                <div className="gps-card-info">
                  <span className="gps-icon">📍</span>
                  <div>
                    <div className="gps-title">
                      {confirmedLocation?.name || (isManual ? "Власна точка (Вручну)" : "GPS Навігація пристрою")}
                      {confirmedLocation?.region && <span className="gps-region-tag"> • {confirmedLocation.region}</span>}
                    </div>
                    <div className="gps-sub">
                      {location
                        ? `${location.lat.toFixed(4)}°N, ${location.lon.toFixed(4)}°E (похибка ~${location.accuracy}м)`
                        : "Очікування координат..."}
                    </div>
                  </div>
                </div>
                <div className="gps-card-actions">
                  {onOpenChangeLocation && (
                    <button
                      type="button"
                      className="tactical-sub-btn primary-action-btn"
                      onClick={() => {
                        onClose();
                        onOpenChangeLocation();
                      }}
                      title="Змінити місто, область, визначити GPS або вказати точку на карті"
                    >
                      ✏️ ЗМІНИТИ ЛОКАЦІЮ
                    </button>
                  )}
                  {onFlyToUser && (
                    <button
                      type="button"
                      className="tactical-sub-btn"
                      onClick={() => {
                        onFlyToUser();
                        onClose();
                      }}
                      title="Перемістити камеру карти до моєї закріпленої точки"
                    >
                      🎯 ФОКУС НА МЕНЕ
                    </button>
                  )}
                  <button
                    type="button"
                    className="tactical-sub-btn"
                    onClick={() => {
                      onResetGps();
                      onClose();
                    }}
                    title="Скинути до поточного супутникового GPS"
                  >
                    🛰️ Моє GPS
                  </button>
                </div>
              </div>

              <div className="tactical-section-title" style={{ marginTop: 14 }}>
                ШВИДКИЙ ПЕРЕХІД ДО СТРАТЕГІЧНИХ МІСТ:
              </div>

              <div className="cities-chips-grid">
                {LOCATIONS.map((loc) => {
                  const isAlarmed =
                    isAlertActiveForRegion(loc.region, activeAlerts) ||
                    isAlertActiveForRegion(loc.name, activeAlerts);
                  return (
                    <button
                      key={loc.name}
                      type="button"
                      className={`city-chip ${isAlarmed ? "city-chip-alarm" : ""}`}
                      onClick={() => {
                        onSelectCity(loc.lat, loc.lon, loc.name, loc.zoom || 10.0);
                        onClose();
                      }}
                    >
                      <span className="city-chip-name">{loc.name}</span>
                      {isAlarmed && <span className="city-chip-beacon">🚨</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 5: IMPACTS (public UI never exposes air-defense interception positions) */}
          {activeTab === "impacts" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">ХРОНОЛОГІЯ ПОВІДОМЛЕНЬ ПРО ВИБУХИ ТА ПРИЛЬОТИ</div>

              {impacts.filter((e) => e.type === "impact").length === 0 ? (
                <div className="empty-state-box">
                  <span className="empty-icon">🛡️</span>
                  <div className="empty-title">Підтверджених прильотів або вибухів за останню годину немає</div>
                  <div className="empty-desc">
                    Координати роботи ППО та військових об'єктів у публічному інтерфейсі не публікуються.
                  </div>
                </div>
              ) : (
                <div className="impacts-list">
                  {impacts
                    .filter((evt) => evt.type === "impact")
                    .map((evt) => (
                      <div
                        key={evt.id}
                        role="button"
                        tabIndex={0}
                        className="impact-item-card item-impact"
                        onClick={() => {
                          onFlyToCoord(evt.lat, evt.lon);
                          onClose();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onFlyToCoord(evt.lat, evt.lon);
                            onClose();
                          }
                        }}
                      >
                        <div className="impact-item-header">
                          <span className="impact-icon">💥</span>
                          <strong className="impact-type-label">ПРИЛІТ / ДЕТОНАЦІЯ</strong>
                          <span className="impact-time">{formatTimeAgo(evt.timestamp)}</span>
                        </div>
                        <div className="impact-item-body">
                          <div className="impact-model">
                            Ціль: <strong>{evt.targetModel}</strong>
                          </div>
                          <div className="impact-region">Регіон: {evt.region}</div>
                          {evt.details && <div className="impact-details">{evt.details}</div>}
                        </div>
                        <div className="impact-action-hint">
                          🔍 Перейти до сектору (~{evt.lat.toFixed(2)}°N, ~{evt.lon.toFixed(2)}°E)
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 6: INTEL & DIAGNOSTICS */}
          {activeTab === "intel" && (
            <div className="tactical-tab-pane">
              <div className="tactical-section-title">AI-АНАЛІТИКА ТА ДІАГНОСТИКА СЕНСОРІВ</div>

              <div className="intel-actions-box">
                <button
                  type="button"
                  className="tactical-primary-btn"
                  style={{ background: "linear-gradient(135deg, #0284c7 0%, #0369a1 100%)" }}
                  onClick={() => {
                    onOpenBriefing();
                    onClose();
                  }}
                >
                  🤖 Запустити тактичний AI-Брифінг
                </button>

                <button
                  type="button"
                  className="tactical-primary-btn"
                  style={{ background: "linear-gradient(135deg, #b45309 0%, #d97706 100%)", marginTop: 8 }}
                  onClick={() => {
                    onOpenReport();
                    onClose();
                  }}
                >
                  📢 Подати рапорт очевидця (Проліт / Вибух)
                </button>
              </div>

              <div
                className="tactical-section-title"
                style={{ marginTop: 16, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
              >
                <span>ФАКТИЧНИЙ СТАН ДЖЕРЕЛ ДАНИХ ТА СЕРВІСІВ:</span>
                <button
                  type="button"
                  onClick={() => setDiagRefreshNonce((n) => n + 1)}
                  disabled={healthLoading}
                  style={{
                    background: "rgba(30, 41, 59, 0.85)",
                    border: "1px solid rgba(148, 163, 184, 0.35)",
                    borderRadius: 6,
                    color: "#e2e8f0",
                    fontSize: 11,
                    padding: "3px 8px",
                    cursor: healthLoading ? "wait" : "pointer"
                  }}
                >
                  {healthLoading ? "⏳" : "🔄 Оновити"}
                </button>
              </div>

              {healthError && (
                <div className="sensor-diag-error-banner">
                  🔴 Помилка опитування діагностики сервера: {healthError}
                </div>
              )}

              {!liveHealth && healthLoading && !healthError && (
                <div className="sensor-diag-loading">⏳ Перевірка фактичного стану всіх API та БД...</div>
              )}

              {liveHealth && (liveHealth as any).failoverActive && (
                <div
                  className="sensor-diag-error-banner"
                  style={{
                    background: "rgba(245, 158, 11, 0.14)",
                    borderColor: "rgba(245, 158, 11, 0.45)",
                    color: "#fde68a",
                    marginBottom: 10
                  }}
                >
                  🟡 Активний резервний контур збору даних (основний вузол тимчасово {(liveHealth as any).renderStatus === "suspended" ? "призупинено" : "недоступний"}). Опитування напряму з публічних каналів моніторингу, дзеркал тривог, ADS-B та Open-Meteo
                  {typeof (liveHealth as any).activeSourcesCount === "number"
                    ? ` (${(liveHealth as any).activeSourcesCount}${typeof (liveHealth as any).totalConfiguredSources === "number" ? `/${(liveHealth as any).totalConfiguredSources}` : ""} активних джерел)`
                    : ""}.
                </div>
              )}

              {liveHealth && !(liveHealth as any).failoverActive && (
                <>
                  <div className="sensors-status-grid">
                    {PRIMARY_MONITORED_SOURCES.map((sourceKey) => {
                      const src = liveHealth.sources?.find((s) => s.name === sourceKey);
                      const label = SOURCE_LABELS_UK[sourceKey] || sourceKey;
                      const state = src?.state ?? "OFFLINE";
                      const records = src?.lastRecordsCount ?? 0;
                      const hasFreshData = state === "LIVE" && records > 0;
                      // Check if a redundant partner ADS-B scanner is actively covering the sector
                      const partnerAdsbKey =
                        sourceKey === "adsb.lol"
                          ? "airplanes.live"
                          : sourceKey === "airplanes.live"
                          ? "adsb.lol"
                          : null;
                      const partnerAdsb = partnerAdsbKey
                        ? liveHealth.sources?.find((s) => s.name === partnerAdsbKey)
                        : null;
                      const coveredByPartner =
                        !hasFreshData &&
                        Boolean(partnerAdsb && partnerAdsb.state === "LIVE" && (partnerAdsb.lastRecordsCount ?? 0) > 0);

                      const isNotConfigured = src?.configured === false;
                      const statusCls = hasFreshData
                        ? "online"
                        : isNotConfigured
                        ? "available"
                        : coveredByPartner
                        ? "degraded"
                        : state === "AVAILABLE"
                        ? "available"
                        : state === "DEGRADED"
                        ? "degraded"
                        : "offline";
                      const badgeText = hasFreshData
                        ? `🟢 АКТИВНО · ${records} зап.`
                        : isNotConfigured
                        ? `⚪ ОЧІКУЄ КЛЮЧІ (НЕ ПІДКЛЮЧЕНО)`
                        : coveredByPartner
                        ? `🟡 РЕЗЕРВ · активний ${partnerAdsbKey === "airplanes.live" ? "ADSB.fi" : "ADS-B.lol"}`
                        : state === "AVAILABLE"
                        ? `🔵 ДОСТУПНО · 0 зап.`
                        : state === "DEGRADED"
                        ? `🟠 ПОМИЛКА (${src?.consecutiveErrors ?? src?.errorCount ?? 1})`
                        : `🔴 НЕДОСТУПНИЙ`;
                      const updatedStr =
                        src && src.lastSuccess > 0
                          ? `${new Date(src.lastSuccess).toLocaleTimeString("uk-UA", {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit"
                            })} (${formatTimeAgo(src.lastSuccess)})`
                          : "немає успішних оновлень";
                      const reasonStr =
                        src?.lastError ||
                        src?.statusReason ||
                        (hasFreshData
                          ? `Відповідь ${src?.lastLatencyMs ?? 0} мс`
                          : "Немає даних від джерела");

                      return (
                        <div key={sourceKey} className="sensor-card">
                          <div className="sensor-name">{label}</div>
                          <div className={`sensor-status ${statusCls}`}>{badgeText}</div>
                          <div className="sensor-meta-line">
                            Оновлено: {updatedStr}
                            {src && src.activeTracksHelped > 0 ? ` · На карті: ${src.activeTracksHelped}` : ""}
                          </div>
                          {(!hasFreshData || src?.lastError) && (
                            <div className="sensor-reason-line">{reasonStr}</div>
                          )}
                        </div>
                      );
                    })}

                    <div className="sensor-card">
                      <div className="sensor-name">База даних та історія</div>
                      <div className={`sensor-status ${liveHealth.database?.ok ? "online" : "offline"}`}>
                        {liveHealth.database?.ok
                          ? `🟢 ОНЛАЙН (${liveHealth.database.latencyMs ?? 0} мс)`
                          : `🔴 ПОМИЛКА БД`}
                      </div>
                      <div className="sensor-meta-line">
                        {liveHealth.intelligenceDb
                          ? `Зведень у БД: ${liveHealth.intelligenceDb.bulletinsStored} · Знімків: ${liveHealth.intelligenceDb.snapshotsStored}`
                          : "Статистика БД відсутня"}
                      </div>
                      {liveHealth.database?.error && (
                        <div className="sensor-reason-line">{liveHealth.database.error}</div>
                      )}
                    </div>

                    <div className="sensor-card">
                      <div className="sensor-name">Автономний Воркер (24/7)</div>
                      <div className={`sensor-status ${liveHealth.watchdog?.memoryMb ? "online" : "offline"}`}>
                        {liveHealth.watchdog?.memoryMb
                          ? `🟢 АКТИВНИЙ · ${liveHealth.watchdog.memoryMb} МБ`
                          : "🔴 НЕМАЄ ДАНИХ ВОРКЕРА"}
                      </div>
                      <div className="sensor-meta-line">
                        {liveHealth.watchdog?.uptimeSeconds !== undefined
                          ? `Аптайм: ${Math.floor(liveHealth.watchdog.uptimeSeconds / 60)} хв · Цілей: ${totalTrackCount}`
                          : "Статус watchdog невідомий"}
                      </div>
                    </div>
                  </div>

                  {Array.isArray(liveHealth.publicFeeds) && liveHealth.publicFeeds.length > 0 && (
                    <>
                      <div className="tactical-section-title" style={{ marginTop: 14 }}>
                        ДЕТАЛІЗАЦІЯ ПУБЛІЧНИХ ДЖЕРЕЛ ОПОВІЩЕНЬ (
                        {liveHealth.publicFeeds.filter((f) => f.status === "live" || f.status === "empty").length}/
                        {liveHealth.publicFeeds.length} ОНЛАЙН):
                      </div>
                      <div className="public-feeds-diag-list">
                        {liveHealth.publicFeeds.map((pf) => {
                          const isLive = pf.status === "live" && pf.recordsCount > 0;
                          const cls = isLive
                            ? "online"
                            : pf.status === "empty"
                            ? "available"
                            : pf.status === "error"
                            ? "offline"
                            : "degraded";
                          const icon = isLive ? "🟢" : pf.status === "empty" ? "🔵" : pf.status === "error" ? "🔴" : "⏳";
                          const timeText =
                            pf.lastSuccessAt > 0
                              ? new Date(pf.lastSuccessAt).toLocaleTimeString("uk-UA", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  second: "2-digit"
                                })
                              : "—";
                          return (
                            <div key={pf.id} className="public-feed-diag-row">
                              <div className="public-feed-diag-top">
                                <span className="public-feed-diag-name">
                                  {icon} {pf.label}
                                </span>
                                <span className={`sensor-status ${cls}`} style={{ marginTop: 0 }}>
                                  {isLive
                                    ? `${pf.recordsCount} зап.${pf.httpStatus !== null ? ` · код ${pf.httpStatus}` : ""}`
                                    : pf.status === "empty"
                                    ? `0 зап.${pf.httpStatus !== null ? ` · код ${pf.httpStatus}` : ""}`
                                    : pf.status === "error"
                                    ? `ПОМИЛКА`
                                    : "Очікування"}
                                </span>
                              </div>
                              <div className="public-feed-diag-sub">
                                <span>Оновлено: {timeText}</span>
                                {pf.lastError && <span className="sensor-reason-line">{pf.lastError}</span>}
                                {!pf.lastError && pf.status === "empty" && (
                                  <span>Немає активних тривожних повідомлень у стрічці</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              )}

              {osintFeed.length > 0 && (
                <>
                  <div className="tactical-section-title" style={{ marginTop: 16 }}>
                    📡 СТРІЧКА ППО В РЕАЛЬНОМУ ЧАСІ ({osintFeed.length}):
                  </div>
                  <div className="intel-live-feed-list">
                    {osintFeed.map((item) => (
                      <button
                        key={item.postRef}
                        type="button"
                        className="intel-feed-item"
                        onClick={() => {
                          if (typeof item.lat === "number" && typeof item.lon === "number") {
                            onFlyToCoord(item.lat, item.lon);
                            onClose();
                          }
                        }}
                      >
                        <div className="intel-feed-item-top">
                          <span className="intel-feed-channel">{item.channelLabel}</span>
                          <span className="intel-feed-age">{formatTimeAgo(item.publishedAt)}</span>
                        </div>
                        <div className="intel-feed-text">{item.text.slice(0, 140)}</div>
                        {(item.cityName || item.model) && (
                          <div className="intel-feed-tags">
                            {item.model && <span className="intel-feed-tag">{item.model}</span>}
                            {item.cityName && <span className="intel-feed-tag city">📍 {item.cityName}</span>}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {onOpenSupport && (
          <div className="tactical-menu-footer">
            <button
              type="button"
              className="support-dev-btn support-dev-btn-wide"
              onClick={() => {
                onClose();
                onOpenSupport();
              }}
            >
              ⭐ Підтримати розробників EYE RADAR
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
