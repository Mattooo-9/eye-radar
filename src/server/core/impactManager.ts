import { haversineMeters } from "../domain/geo.js";
import { isProtectedDefenseInfrastructureText } from "../domain/opsecGuard.js";
import type { ImpactEvent, TrackType } from "../domain/types.js";

export const IMPACT_TTL_MS = 60 * 60 * 1000;      // 60 minutes for impacts / explosions
export const INTERCEPT_TTL_MS = 10 * 60 * 1000;   // 10 minutes for interceptions / shootdowns

export class ImpactManager {
  private events: ImpactEvent[] = [];
  private readonly maxEvents = 60;

  recordEvent(event: ImpactEvent, now = Date.now()): void {
    if (
      !event ||
      !Number.isFinite(event.lat) ||
      !Number.isFinite(event.lon) ||
      event.lat < -90 ||
      event.lat > 90 ||
      event.lon < -180 ||
      event.lon > 180 ||
      !Number.isFinite(event.timestamp) ||
      event.timestamp > now + 60_000
    ) {
      return;
    }
    if (
      isProtectedDefenseInfrastructureText(event.details) ||
      isProtectedDefenseInfrastructureText(event.targetModel) ||
      isProtectedDefenseInfrastructureText(event.region)
    ) {
      return;
    }

    // Prune expired events first so stale items never block new alerts or evict live 60m impacts
    this.events = this.events.filter((e) => {
      const ttl = e.type === "impact" ? IMPACT_TTL_MS : INTERCEPT_TTL_MS;
      return now - e.timestamp <= ttl;
    });

    // Avoid dropping duplicate badges directly on top of recent nearby events within 2 minutes (~5.5 km)
    const isDuplicate = this.events.some(
      (e) =>
        haversineMeters(e.lat, e.lon, event.lat, event.lon) < 5_500 &&
        Math.abs(e.timestamp - event.timestamp) < 2 * 60 * 1000 &&
        e.type === event.type
    );
    if (isDuplicate) return;

    this.events.push(event);
    this.events.sort((a, b) => b.timestamp - a.timestamp);
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(0, this.maxEvents);
    }
  }

  createAndRecord(
    type: "impact" | "intercept",
    lat: number,
    lon: number,
    targetModel: string,
    targetType: TrackType,
    region: string,
    details?: string
  ): ImpactEvent {
    const event: ImpactEvent = {
      id: `evt-${type}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
      type,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      timestamp: Date.now(),
      targetModel,
      targetType,
      region,
      details
    };
    this.recordEvent(event);
    return event;
  }

  getRecentEvents(now = Date.now()): ImpactEvent[] {
    this.events = this.events.filter((e) => {
      const ttl = e.type === "impact" ? IMPACT_TTL_MS : INTERCEPT_TTL_MS;
      return now - e.timestamp <= ttl;
    });
    return [...this.events];
  }

  /**
   * Public-safe event list: strictly returns verified/reported strike impacts (`type === "impact"`),
   * never air-defense interception locations (`type === "intercept"`).
   */
  getPublicEvents(now = Date.now()): ImpactEvent[] {
    return this.getRecentEvents(now).filter(
      (e) =>
        e.type === "impact" &&
        !isProtectedDefenseInfrastructureText(e.details) &&
        !isProtectedDefenseInfrastructureText(e.targetModel) &&
        !isProtectedDefenseInfrastructureText(e.region)
    );
  }

  clear(): void {
    this.events = [];
  }
}

export const impactManager = new ImpactManager();
