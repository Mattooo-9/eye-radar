// src/client/lib/trackStore.ts
import { SpatialIndex } from "./spatialIndex.js";
import type { TrackPacket, ImpactEvent } from "../hooks/useWsRadar.js";
import { getTierConfig, type PerformanceTier } from "./hardwareBenchmark.js";
import { inspectPacketTruthfulness } from "./uiTruthfulnessGuard.js";

export interface RingBufferTrail {
  buffer: Float32Array; // [lat0, lon0, lat1, lon1, ...]
  capacity: number; // max points (e.g. 6, 12, 24)
  count: number;
  head: number; // index of next write
}

export interface ClientUncertaintyEvent {
  id: string;
  lat: number;
  lon: number;
  uncertaintyRadius: number; // in meters
  confidence: number;
  source: string;
  sourceFamily: string;
  label: string;
  timestamp: number;
  details?: string;
}

export const isCivilAviation = (packet: TrackPacket): boolean => {
  const type = packet[1];
  const model = (packet[11] || "").toUpperCase();
  const callsign = (packet[12] || "").toUpperCase();

  // Non-aircraft (drones, missiles, bombs, fpv, unknown contacts) are NEVER civil aviation
  if (type !== "aircraft" && type !== "helicopter") {
    return false;
  }

  // Known commercial airline prefixes are ALWAYS civil aviation regardless of model label
  const civilPrefixes = [
    "RYR", "WZZ", "WMT", "WUK", "LOT", "DLH", "KLM", "AFR", "BAW", "THY", "AUA",
    "SXS", "PGT", "EZY", "EZS", "SAS", "FIN", "BTI", "ENT", "TOM", "FDB", "AAR",
    "ETH", "ROT", "CAI", "ISR", "FDX", "UPS", "EXS", "CCA", "SIA", "RYS", "NSZ",
    "VLG", "UAE", "QTR", "ETD", "ELY", "AEE", "TVS"
  ];
  if (civilPrefixes.some((p) => callsign.startsWith(p))) {
    return true;
  }

  // Explicit military, government, reconnaissance or tanker indicators are NEVER civil aviation
  if (
    model.includes("MIL_") ||
    model.includes("MILITARY") ||
    model.includes("ВІЙСЬКОВ") ||
    model.includes("ТРАНСПОРТ") ||
    model.includes("ДРЛВ") ||
    model.includes("ТАНКЕР") ||
    model.includes("РОЗВІДКА") ||
    model.includes("ВИНИЩУВАЧ") ||
    model.includes("ГЕЛІКОПТЕР") ||
    model.includes("ISR") ||
    model.includes("ТАКТИЧН") ||
    model.includes("UA AIRSPACE") ||
    model.includes("RECON") ||
    model.includes("TANKER") ||
    model.includes("AWACS") ||
    model.includes("PEACE EAGLE") ||
    model.includes("FIGHTER") ||
    model.includes("BOMBER") ||
    model.includes("STRATOTANKER") ||
    model.includes("PEGASUS") ||
    model.includes("GLOBEMASTER") ||
    model.includes("POSEIDON") ||
    model.includes("HERCULES") ||
    model.includes("SPARTAN") ||
    model.includes("C-27") ||
    model.includes("C27") ||
    model.includes("C-130") ||
    model.includes("C130") ||
    model.includes("A400") ||
    model.includes("A-400") ||
    model.includes("ATLAS") ||
    model.includes("C295") ||
    model.includes("C-295") ||
    model.includes("PERSUADER") ||
    model.includes("SKYTRUCK") ||
    model.includes("M-28") ||
    model.includes("M28") ||
    model.includes("C-37") ||
    model.includes("C37") ||
    model.includes("C-21") ||
    model.includes("C21") ||
    model.includes("C-26") ||
    model.includes("C26") ||
    model.includes("METRO") ||
    model.includes("K35R") ||
    model.includes("KC-") ||
    model.includes("E-3") ||
    model.includes("E-7") ||
    model.includes("P-8") ||
    model.includes("C-17") ||
    model.includes("RQ-") ||
    model.includes("MQ-") ||
    model.includes("F-16") ||
    model.includes("F-15") ||
    model.includes("F-35") ||
    model.includes("TYPHOON") ||
    model.includes("RAFALE") ||
    model.includes("GRIPEN") ||
    model.includes("MIRAGE") ||
    model.includes("SU-") ||
    model.includes("MIG-") ||
    model.includes("TU-") ||
    model.includes("AN-") ||
    model.includes("IL-") ||
    callsign.includes("FORTE") ||
    callsign.includes("HOMER") ||
    callsign.includes("JAKE") ||
    callsign.includes("LAGR") ||
    callsign.includes("VIPER") ||
    callsign.includes("NATO") ||
    callsign.includes("REACH") ||
    callsign.includes("ASCOT") ||
    callsign.includes("TUAF") ||
    callsign.includes("PAROL") ||
    callsign.includes("USAF") ||
    /(?:^|[\s_-])(?:RED\d|RCH\d|BRK\d|CTM\d|HVK\d|MMF\d|ROF\d|BAF\d|GAF\d|IAM\d|RFR\d|PLF\d|HAF\d|CNV\d|DAF\d|SQF\d|CEF\d|HRZ\d|FAF\d|RCH|BRK|CTM|HVK|MMF|ROF|BAF|GAF|IAM|RFR|PLF|HAF|CNV|DAF|SQF|CEF|HRZ|FAF|RAFR)(?=$|[\s_-]|\d)/.test(callsign)
  ) {
    return false;
  }

  // Known commercial airlines, airframes, or standard civilian transponder flights
  return true;
};

export class MutableTrackStore {
  private tracks = new Map<string, TrackPacket>();
  private receivedAtById = new Map<string, number>();
  private syncedOnce = false;
  private activeList: TrackPacket[] = [];
  private listDirty = true;
  private trails = new Map<string, RingBufferTrail>();
  private spatialIndex = new SpatialIndex<TrackPacket>(16);
  private impacts: ImpactEvent[] = [];
  private uncertaintyEvents: ClientUncertaintyEvent[] = [];
  private listeners = new Set<() => void>();
  private lastNotifyTime = 0;
  private notifyTimer: any = null;
  private tier: PerformanceTier = "NORMAL";
  private sensorUncertaintyCount = 0;

  private cleanupTimer?: ReturnType<typeof setInterval>;

  constructor() {
    // Automatic TTL cleanup every 10 seconds
    if (typeof window !== "undefined") {
      this.cleanupTimer = setInterval(() => {
        this.cleanupExpiredTracks();
      }, 10_000);
    }
  }

  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
  }

  setTier(tier: PerformanceTier): void {
    this.tier = tier;
  }

  getTier(): PerformanceTier {
    return this.tier;
  }

  /**
   * Ingests a binary delta update:
   * Coalesces by trackId, updates ring buffers, updates spatial index.
   * Completely bypasses React state!
   */
  ingestDelta(updatedTracks: TrackPacket[], removedIds: string[] = []): void {
    const config = getTierConfig(this.tier);
    const trailCapacity = config.trailPoints;
    const localNow = Date.now();
    this.syncedOnce = true;

    // 1. Remove expired / dropped IDs
    for (const id of removedIds) {
      this.tracks.delete(id);
      this.receivedAtById.delete(id);
      this.trails.delete(id);
    }

    // 2. Coalesce and update incoming tracks after independent client-side truthfulness check
    for (const packet of updatedTracks) {
      const id = packet[0];
      if (!inspectPacketTruthfulness(packet).valid) {
        this.tracks.delete(id);
        this.receivedAtById.delete(id);
        this.trails.delete(id);
        continue;
      }
      const lat = packet[2];
      const lon = packet[3];

      const prevTrack = this.tracks.get(id);
      const posUnchanged = Boolean(prevTrack && Math.abs(prevTrack[2] - lat) <= 1e-6 && Math.abs(prevTrack[3] - lon) <= 1e-6);
      this.tracks.set(id, packet);
      if (!posUnchanged || !this.receivedAtById.has(id)) {
        this.receivedAtById.set(id, localNow);
      }

      // Skip allocating ring-buffer trails for drones/FPV (never drawn behind uav/fpv per product spec)
      if (packet[1] === "uav" || packet[1] === "fpv") {
        this.trails.delete(id);
        continue;
      }

      // Maintain fixed-size ring buffer for target trails (preserve recent points across tier changes)
      let trail = this.trails.get(id);
      if (!trail || trail.capacity !== trailCapacity) {
        const nextTrail: RingBufferTrail = {
          buffer: new Float32Array(trailCapacity * 2),
          capacity: trailCapacity,
          count: 0,
          head: 0
        };
        if (trail && trail.count > 0) {
          const oldCap = trail.capacity;
          const oldStart = trail.count < oldCap ? 0 : trail.head;
          const copyCount = Math.min(trail.count, trailCapacity);
          const skip = trail.count - copyCount;
          for (let i = 0; i < copyCount; i++) {
            const oldIdx = ((oldStart + skip + i) % oldCap) * 2;
            const newIdx = i * 2;
            nextTrail.buffer[newIdx] = trail.buffer[oldIdx];
            nextTrail.buffer[newIdx + 1] = trail.buffer[oldIdx + 1];
          }
          nextTrail.count = copyCount;
          nextTrail.head = copyCount % trailCapacity;
        }
        trail = nextTrail;
        this.trails.set(id, trail);
      }

      let shouldPush = trail.count === 0;
      if (!shouldPush) {
        const prevIdx = (((trail.head - 1 + trail.capacity) % trail.capacity) * 2);
        const prevLat = trail.buffer[prevIdx];
        const prevLon = trail.buffer[prevIdx + 1];
        shouldPush = Math.abs(prevLat - lat) > 0.0001 || Math.abs(prevLon - lon) > 0.0001;
      }

      if (shouldPush) {
        const idx = (trail.head * 2) % (trail.capacity * 2);
        trail.buffer[idx] = lat;
        trail.buffer[idx + 1] = lon;
        trail.head = (trail.head + 1) % trail.capacity;
        if (trail.count < trail.capacity) {
          trail.count++;
        }
      }
    }

    this.listDirty = true;
    this.rebuildSpatialIndex();
    this.scheduleNotify();
  }

  /**
   * Complete snapshot replacement — preserves existing motion trails for active targets
   * so periodic HTTP syncs never wipe smooth trajectory wakes on the map.
   */
  replaceSnapshot(allTracks: TrackPacket[]): void {
    const nextIds = new Set(allTracks.map((t) => t[0]));
    const removedIds: string[] = [];
    for (const id of this.tracks.keys()) {
      if (!nextIds.has(id)) {
        removedIds.push(id);
      }
    }
    this.ingestDelta(allTracks, removedIds);
  }

  /**
   * Seeds verified multi-point corridor history (e.g. from /api/targets measuredHistory)
   * when the client does not yet hold a multi-point trail for this track.
   */
  seedTrail(id: string, points: Array<[number, number]>): void {
    if (!id || !Array.isArray(points) || points.length < 2) return;
    if (!this.tracks.has(id)) return;
    const existing = this.trails.get(id);
    if (existing && existing.count >= points.length) return;

    const config = getTierConfig(this.tier);
    const trailCapacity = config.trailPoints;
    const trail: RingBufferTrail = {
      buffer: new Float32Array(trailCapacity * 2),
      capacity: trailCapacity,
      count: 0,
      head: 0
    };
    for (const [lat, lon] of points.slice(-trailCapacity)) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (trail.count > 0) {
        const prevIdx = (((trail.head - 1 + trail.capacity) % trail.capacity) * 2);
        if (Math.abs(trail.buffer[prevIdx] - lat) <= 0.0001 && Math.abs(trail.buffer[prevIdx + 1] - lon) <= 0.0001) {
          continue;
        }
      }
      const idx = (trail.head * 2) % (trail.capacity * 2);
      trail.buffer[idx] = lat;
      trail.buffer[idx + 1] = lon;
      trail.head = (trail.head + 1) % trail.capacity;
      if (trail.count < trail.capacity) trail.count++;
    }
    if (trail.count >= 2) {
      this.trails.set(id, trail);
    }
  }

  /**
   * Rebuilds the RBush spatial index for fast viewport queries (<0.2ms)
   */
  private rebuildSpatialIndex(): void {
    const items = [];
    for (const packet of this.tracks.values()) {
      items.push({
        minX: packet[3], // lon
        minY: packet[2], // lat
        maxX: packet[3],
        maxY: packet[2],
        item: packet
      });
    }
    this.spatialIndex.clear();
    this.spatialIndex.load(items);
  }

  /**
   * Viewport culling query: returns only targets within the bounding box
   */
  searchViewport(minLon: number, minLat: number, maxLon: number, maxLat: number): TrackPacket[] {
    return this.spatialIndex.search({
      minX: minLon,
      minY: minLat,
      maxX: maxLon,
      maxY: maxLat
    });
  }

  /**
   * Retrieves chronological points from the fixed-size ring buffer for drawing motion vectors
   */
  getTrailPoints(id: string): Array<[lat: number, lon: number]> {
    const trail = this.trails.get(id);
    if (!trail || trail.count === 0) return [];

    const points: Array<[lat: number, lon: number]> = [];
    const cap = trail.capacity;
    const start = trail.count < cap ? 0 : trail.head;

    for (let i = 0; i < trail.count; i++) {
      const idx = ((start + i) % cap) * 2;
      points.push([trail.buffer[idx], trail.buffer[idx + 1]]);
    }
    return points;
  }

  getTrack(id: string): TrackPacket | undefined {
    return this.tracks.get(id);
  }

  getReceivedAt(id: string): number | undefined {
    return this.receivedAtById.get(id);
  }

  getAllTracks(): TrackPacket[] {
    if (this.listDirty) {
      this.activeList = Array.from(this.tracks.values());
      this.listDirty = false;
    }
    return this.activeList;
  }

  getTrackCount(): number {
    return this.tracks.size;
  }

  hasSyncedOnce(): boolean {
    return this.syncedOnce;
  }

  setImpacts(events: ImpactEvent[]): void {
    this.impacts = events;
    this.scheduleNotify();
  }

  getImpacts(): ImpactEvent[] {
    return this.impacts;
  }

  setUncertaintyEvents(events: ClientUncertaintyEvent[]): void {
    this.uncertaintyEvents = events;
    let count = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.sourceFamily !== "thermal" && !e.source.includes("firms")) count++;
    }
    this.sensorUncertaintyCount = count;
    this.scheduleNotify();
  }

  getUncertaintyEvents(): ClientUncertaintyEvent[] {
    return this.uncertaintyEvents;
  }

  getUncertaintyCount(): number {
    return this.uncertaintyEvents.length;
  }

  getLiveTracks(): TrackPacket[] {
    return this.getAllTracks().filter((p) => !isCivilAviation(p));
  }

  getAviationTracks(): TrackPacket[] {
    return this.getAllTracks().filter((p) => isCivilAviation(p));
  }

  getFirmsEvents(): ClientUncertaintyEvent[] {
    return this.uncertaintyEvents.filter(
      (e) => e.sourceFamily === "thermal" || e.source.includes("firms")
    );
  }

  getSensorUncertaintyEvents(): ClientUncertaintyEvent[] {
    return this.uncertaintyEvents.filter(
      (e) => e.sourceFamily !== "thermal" && !e.source.includes("firms")
    );
  }

  /** O(1) check: cached count of sensor uncertainty events (non-thermal, non-FIRMS) */
  getSensorUncertaintyCount(): number {
    return this.sensorUncertaintyCount;
  }

  /**
   * Sweeps stale tracks that haven't received updates locally in >60 seconds.
   * Uses local receive time (receivedAtById) so phones with fast/skewed clocks NEVER wipe live targets!
   */
  cleanupExpiredTracks(now = Date.now(), maxAgeMs = 60_000): void {
    let removed = false;
    for (const [id, packet] of this.tracks.entries()) {
      const receivedAt = this.receivedAtById.get(id) ?? packet[6] ?? now;
      const effectiveTtl = id.startsWith("citizen-") ? Math.max(maxAgeMs, 5 * 60_000) : maxAgeMs;
      if (now - receivedAt > effectiveTtl) {
        this.tracks.delete(id);
        this.receivedAtById.delete(id);
        this.trails.delete(id);
        removed = true;
      }
    }
    if (removed) {
      this.listDirty = true;
      this.rebuildSpatialIndex();
      this.scheduleNotify();
    }
  }

  /**
   * Subscribes UI components to throttled state changes (1Hz)
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private clientMetrics = {
    tracksDecoded: 0,
    tracksStored: 0,
    tracksVisible: 0,
    tracksPerimeter: 0,
    tracksCulled: 0,
    frameCount: 0,
    cullReason: "none"
  };

  recordDecoded(count: number): void {
    this.clientMetrics.tracksDecoded += count;
    this.clientMetrics.tracksStored = this.tracks.size;
  }

  recordRenderFrame(visible: number, perimeter: number, culled: number, cullReason = "none"): void {
    this.clientMetrics.tracksStored = this.tracks.size;
    this.clientMetrics.tracksVisible = visible;
    this.clientMetrics.tracksPerimeter = perimeter;
    this.clientMetrics.tracksCulled = culled;
    this.clientMetrics.cullReason = cullReason;
    this.clientMetrics.frameCount++;
  }

  getClientMetrics() {
    return {
      tracksDecoded: this.clientMetrics.tracksDecoded,
      tracksStored: this.tracks.size,
      tracksVisible: this.clientMetrics.tracksVisible,
      tracksPerimeter: this.clientMetrics.tracksPerimeter,
      tracksCulled: this.clientMetrics.tracksCulled,
      cullReason: this.clientMetrics.cullReason,
      frameCount: this.clientMetrics.frameCount
    };
  }

  private scheduleNotify(): void {
    const now = performance.now();
    // Throttle UI subscriber notifications to once per 800ms to avoid React re-render thrashing
    if (now - this.lastNotifyTime > 800) {
      this.lastNotifyTime = now;
      for (const fn of this.listeners) {
        try {
          fn();
        } catch {}
      }
    } else if (!this.notifyTimer) {
      this.notifyTimer = setTimeout(() => {
        this.notifyTimer = null;
        this.lastNotifyTime = performance.now();
        for (const fn of this.listeners) {
          try {
            fn();
          } catch {}
        }
      }, 800);
    }
  }
}

export const trackStore = new MutableTrackStore();
if (typeof window !== "undefined") {
  (window as any).__eyeRadarPipelineDiagnostics = () => trackStore.getClientMetrics();
}
