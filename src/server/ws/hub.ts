import { createHash } from "node:crypto";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { applyDynamicJitter } from "../core/jitter.js";
import type { ClientSession, CompactTrackPacket, ImpactEvent, UserLocation } from "../domain/types.js";
import type { UncertaintyEvent } from "../domain/uncertaintyEvent.js";
import { encodeBinarySnapshot, encodeBinaryDelta, encodeBinaryImpacts } from "../../common/binaryCodec.js";

type ExtendedSession = ClientSession & {
  lastSeenSeq?: number;
  lastHeartbeat?: number;
  binaryMode?: boolean;
  pendingCongestedTracks?: Map<string, CompactTrackPacket>;
  pendingCongestedRemoved?: Set<string>;
  lastKnownState?: Map<string, CompactTrackPacket>;
};

type IncomingClientMessage =
  | [kind: 0 | 1, userId: string, lat: number, lon: number, accuracy: number, timestamp: number, trustScore?: number, flags?: string]
  | [kind: 8, lastSeq: number] // resume / reconcile request
  | [kind: 9, clientTimestamp: number, mode?: "ping" | "pong"]; // ping or pong

interface CachedDelta {
  seq: number;
  timestamp: number;
  binaryBuffer: Uint8Array;
  tracks: CompactTrackPacket[];
  removedIds: string[];
}

export class RadarHub {
  private readonly sessions = new Map<WebSocket, ExtendedSession>();
  private currentSeq = 0;
  private heartbeatTimer?: NodeJS.Timeout;
  private readonly deltaHistory: CachedDelta[] = [];
  private readonly maxDeltaHistory = 120;

  private initialSnapshotProvider?: () => CompactTrackPacket[];
  private binarySnapshotProvider?: () => Uint8Array;
  private initialUncertaintyProvider?: () => UncertaintyEvent[];

  constructor(private readonly wss: WebSocketServer) {
    this.wss.on("connection", (socket) => {
      const session: ExtendedSession = {
        userId: createHash("sha1").update(`${Date.now()}:${Math.random()}`).digest("hex"),
        trustScore: 100,
        anomalyFlags: [],
        lastHeartbeat: Date.now(),
        binaryMode: true
      };
      this.sessions.set(socket, session);

      // Send initial track snapshot immediately
      if (this.binarySnapshotProvider) {
        try {
          const bin = this.binarySnapshotProvider();
          if (bin && bin.length > 0) {
            socket.send(bin, { binary: true });
          }
        } catch {}
      } else if (this.initialSnapshotProvider) {
        try {
          const packets = this.initialSnapshotProvider();
          if (packets && packets.length > 0) {
            socket.send(JSON.stringify([0, Date.now(), packets, this.currentSeq]));
          }
        } catch {}
      }

      // Send initial uncertainty events immediately
      if (this.initialUncertaintyProvider) {
        try {
          const events = this.initialUncertaintyProvider();
          if (events && events.length > 0) {
            socket.send(JSON.stringify([3, Date.now(), events]), { binary: false });
          }
        } catch {}
      }

      socket.on("message", (data) => this.onMessage(socket, data));
      socket.on("pong", () => {
        const s = this.sessions.get(socket);
        if (s) s.lastHeartbeat = Date.now();
      });
      socket.on("close", () => {
        this.sessions.delete(socket);
      });
    });

    // 20-second heartbeat detects dead connections while cutting ping frames by 75%
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat();
    }, 20_000);
    this.heartbeatTimer.unref();
  }

  setInitialSnapshotProvider(provider: () => CompactTrackPacket[]): void {
    this.initialSnapshotProvider = provider;
  }

  setBinarySnapshotProvider(provider: () => Uint8Array): void {
    this.binarySnapshotProvider = provider;
  }

  setInitialUncertaintyProvider(provider: () => UncertaintyEvent[]): void {
    this.initialUncertaintyProvider = provider;
  }

  getClientCount(): number {
    return this.sessions.size;
  }

  private sendHeartbeat(): void {
    if (this.sessions.size === 0) {
      return;
    }
    const now = Date.now();
    const payload = JSON.stringify([9, now, this.currentSeq, "ping"]);

    for (const [socket, session] of this.sessions.entries()) {
      if (socket.readyState === socket.OPEN) {
        // Drop truly dead client if no WS pong or app heartbeat response in 45s
        if (session.lastHeartbeat && now - session.lastHeartbeat > 45_000) {
          socket.terminate();
          this.sessions.delete(socket);
          continue;
        }
        try {
          socket.ping();
        } catch {}
        try {
          socket.send(payload, { binary: false });
        } catch {}
      }
    }
  }

  broadcastTracks(
    packets: CompactTrackPacket[],
    seq?: number,
    binaryBuffer?: Uint8Array,
    removedIds: string[] = []
  ): void {
    const now = Date.now();
    this.currentSeq = seq ?? (this.currentSeq + 1);

    if (binaryBuffer) {
      this.deltaHistory.push({
        seq: this.currentSeq,
        timestamp: now,
        binaryBuffer,
        tracks: packets,
        removedIds
      });
      if (this.deltaHistory.length > this.maxDeltaHistory) {
        this.deltaHistory.shift();
      }
    }

    if (this.sessions.size === 0) {
      return;
    }

    for (const [socket, session] of this.sessions.entries()) {
      if (socket.readyState !== socket.OPEN) {
        continue;
      }

      // Backpressure protection: when client buffer is congested (> 64 KB),
      // accumulate deltas by trackId and keep the latest state so no critical updates are lost.
      if (socket.bufferedAmount > 64 * 1024) {
        session.pendingCongestedTracks ??= new Map();
        session.pendingCongestedRemoved ??= new Set();

        for (const t of packets) {
          session.pendingCongestedTracks.set(t[0], t);
          session.pendingCongestedRemoved.delete(t[0]);
        }
        for (const rid of removedIds) {
          session.pendingCongestedTracks.delete(rid);
          session.pendingCongestedRemoved.add(rid);
        }
        continue;
      }

      // If client was previously congested, consolidate accumulated backlog with current deltas
      if (
        (session.pendingCongestedTracks && session.pendingCongestedTracks.size > 0) ||
        (session.pendingCongestedRemoved && session.pendingCongestedRemoved.size > 0)
      ) {
        for (const t of packets) {
          session.pendingCongestedTracks!.set(t[0], t);
          session.pendingCongestedRemoved!.delete(t[0]);
        }
        for (const rid of removedIds) {
          session.pendingCongestedTracks!.delete(rid);
          session.pendingCongestedRemoved!.add(rid);
        }

        const consolidatedTracks = Array.from(session.pendingCongestedTracks!.values());
        const consolidatedRemoved = Array.from(session.pendingCongestedRemoved!);

        session.pendingCongestedTracks?.clear();
        session.pendingCongestedRemoved?.clear();

        if (session.binaryMode) {
          const consolidatedBuffer = encodeBinaryDelta(
            consolidatedTracks,
            consolidatedRemoved,
            this.currentSeq,
            now,
            session.lastKnownState
          );
          socket.send(consolidatedBuffer, { binary: true });
        } else {
          const payload = JSON.stringify([
            0,
            now,
            applyDynamicJitter(consolidatedTracks, session.location),
            this.currentSeq
          ]);
          socket.send(payload, { binary: false });
        }

        session.lastKnownState ??= new Map();
        for (const t of consolidatedTracks) {
          session.lastKnownState.set(t[0], t);
        }
        for (const rid of consolidatedRemoved) {
          session.lastKnownState.delete(rid);
        }
        continue;
      }

      // Normal un-congested transmission
      if (session.binaryMode && binaryBuffer) {
        socket.send(binaryBuffer, { binary: true });
      } else {
        const payload = JSON.stringify([
          0,
          now,
          applyDynamicJitter(packets, session.location),
          this.currentSeq
        ]);
        socket.send(payload, { binary: false });
      }

      if (session.lastKnownState) {
        for (const t of packets) {
          session.lastKnownState.set(t[0], t);
        }
        for (const rid of removedIds) {
          session.lastKnownState.delete(rid);
        }
      }
    }
  }

  broadcastImpacts(impacts: ImpactEvent[]): void {
    if (this.sessions.size === 0) return;
    const now = Date.now();
    const bin = encodeBinaryImpacts(impacts, now);
    const jsonPayload = JSON.stringify([2, now, impacts]);

    for (const [socket, session] of this.sessions.entries()) {
      if (socket.readyState === socket.OPEN) {
        if (socket.bufferedAmount > 64 * 1024) {
          continue;
        }
        if (session.binaryMode) {
          socket.send(bin, { binary: true });
        } else {
          socket.send(jsonPayload, { binary: false });
        }
      }
    }
  }

  broadcastUncertaintyEvents(events: UncertaintyEvent[]): void {
    if (this.sessions.size === 0) return;
    const now = Date.now();
    const jsonPayload = JSON.stringify([3, now, events]);

    for (const [socket] of this.sessions.entries()) {
      if (socket.readyState === socket.OPEN) {
        if (socket.bufferedAmount > 64 * 1024) {
          continue;
        }
        socket.send(jsonPayload, { binary: false });
      }
    }
  }

  private onMessage(socket: WebSocket, rawData: RawData): void {
    try {
      const parsed = JSON.parse(rawData.toString()) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) {
        socket.send(JSON.stringify([9, "bad_message"]));
        return;
      }
      const kind = parsed[0];
      const session = this.sessions.get(socket);
      if (!session) return;

      session.lastHeartbeat = Date.now();

      // Kind 9: Client Ping / Pong
      if (kind === 9) {
        const mode = parsed[2];
        // Client pong replying to our server heartbeat: lastHeartbeat is already refreshed above; do not echo back.
        if (mode === "pong") {
          return;
        }
        const clientSent = Number(parsed[1]) || Date.now();
        const rtt = Math.max(0, Date.now() - clientSent);
        if (socket.readyState === socket.OPEN && socket.bufferedAmount <= 128 * 1024) {
          socket.send(JSON.stringify([9, Date.now(), rtt, "pong"]));
        }
        return;
      }

      // Kind 8: Client Reconnect Resume / Resync request
      if (kind === 8) {
        const clientLastSeq = Number(parsed[1] || 0);
        if (!Number.isFinite(clientLastSeq) || clientLastSeq < 0) {
          socket.send(JSON.stringify([9, "bad_message"]));
          return;
        }
        session.lastSeenSeq = clientLastSeq;
        session.pendingCongestedTracks?.clear();
        session.pendingCongestedRemoved?.clear();
        session.lastKnownState?.clear();

        // 1. Reconciliation: If client recently disconnected and gap is within history window
        if (clientLastSeq > 0 && this.currentSeq > clientLastSeq) {
          const missedDeltas = this.deltaHistory.filter((d) => d.seq > clientLastSeq);
          if (
            missedDeltas.length > 0 &&
            missedDeltas[0].seq === clientLastSeq + 1 &&
            missedDeltas[missedDeltas.length - 1].seq === this.currentSeq
          ) {
            // Replay missed contiguous deltas in exact chronological order
            for (const d of missedDeltas) {
              if (socket.readyState !== socket.OPEN || socket.bufferedAmount > 128 * 1024) break;
              try {
                if (session.binaryMode && d.binaryBuffer) {
                  socket.send(d.binaryBuffer, { binary: true });
                } else {
                  socket.send(
                    JSON.stringify([
                      0,
                      d.timestamp,
                      applyDynamicJitter(d.tracks, session.location),
                      d.seq
                    ])
                  );
                }
              } catch {
                break;
              }
            }
            return;
          }
        }

        // 2. Fallback: Full snapshot if gap is too wide (> 120 packets) or fresh connect
        if (socket.readyState !== socket.OPEN || socket.bufferedAmount > 128 * 1024) return;
        if (this.binarySnapshotProvider && session.binaryMode) {
          try {
            const bin = this.binarySnapshotProvider();
            socket.send(bin, { binary: true });
          } catch {}
        } else if (this.initialSnapshotProvider) {
          try {
            const packets = this.initialSnapshotProvider();
            socket.send(JSON.stringify([0, Date.now(), packets, this.currentSeq]));
          } catch {}
        }
        return;
      }

      // Kind 0/1: User location update
      if (kind === 0 || kind === 1) {
        const [, userId, lat, lon, accuracy, timestamp, trustScore, flags] = parsed;
        if (
          typeof lat !== "number" ||
          !Number.isFinite(lat) ||
          lat < -90 ||
          lat > 90 ||
          typeof lon !== "number" ||
          !Number.isFinite(lon) ||
          lon < -180 ||
          lon > 180
        ) {
          socket.send(JSON.stringify([9, "bad_message"]));
          return;
        }
        const safeAccuracy = typeof accuracy === "number" && Number.isFinite(accuracy) ? Math.max(0, Math.min(100_000, accuracy)) : 50;
        const safeTimestamp = typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now();
        const location: UserLocation = { lat, lon, accuracy: safeAccuracy, timestamp: safeTimestamp };
        if (typeof userId === "string" && userId.trim().length > 0) {
          session.userId = userId.trim().slice(0, 64);
        }
        session.location = location;
        if (typeof trustScore === "number" && Number.isFinite(trustScore)) {
          session.trustScore = Math.max(0, Math.min(100, trustScore));
        }
        session.anomalyFlags = typeof flags === "string"
          ? flags.slice(0, 256).split("|").filter(Boolean).slice(0, 12)
          : [];

        if (socket.readyState === socket.OPEN && socket.bufferedAmount <= 128 * 1024) {
          socket.send(JSON.stringify([1, session.trustScore, session.anomalyFlags.join("|")]));
        }
      }
    } catch {
      try {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify([9, "bad_message"]));
        }
      } catch {}
    }
  }
}
