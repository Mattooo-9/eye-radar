import { useEffect, useMemo, useRef, useState } from "react";
import type { TrustedLocation } from "../location/useTrustedLocation";
import {
  decodeBinaryTracks,
  decodeBinaryImpacts,
  BINARY_MAGIC,
  PROTOCOL_VERSION
} from "../../common/binaryCodec.js";
import type { CompactTrackPacket, ThreatLevel } from "../../server/domain/types.js";
import { trackStore, type ClientUncertaintyEvent } from "../lib/trackStore.js";
import { OPENFREEMAP_DARK_STYLE_URL } from "../lib/mapStyles.js";
import { filterTruthfulDisplayPackets } from "../lib/uiTruthfulnessGuard.js";
import { fetchWithTimeout } from "../lib/compatFetch.js";
import { safeStorageGet, safeStorageSet } from "../lib/safeStorage.js";

export interface ImpactEvent {
  id: string;
  type: "impact" | "intercept";
  lat: number;
  lon: number;
  timestamp: number;
  targetModel: string;
  targetType: string;
  region: string;
  details?: string;
}

export type TrackPacket = CompactTrackPacket;

interface ConfigResponse {
  wsUrl: string;
  mapStyleUrl: string;
  pmtilesUrl?: string;
}

interface TargetApiResponse {
  tracks?: Array<{
    id: string;
    type: any;
    dataCategory?: string;
    lat: number;
    lon: number;
    heading: number;
    measuredHeading?: number;
    measuredHistory?: Array<[number, number, number]>;
    speed: number;
    timestamp: number;
    confidence?: number;
    uncertaintyRadius?: number;
    threatLevel?: string;
    altitude?: number;
    model?: string;
    callsign?: string;
  }>;
}

export const useWsRadar = (
  userId: string,
  location: TrustedLocation | null,
  trustScore: number,
  flags: string[]
) => {
  const [packets, setPackets] = useState<TrackPacket[]>(() => {
    try {
      const raw = safeStorageGet("eye-radar-tracks-v2");
      if (raw) {
        const parsed = JSON.parse(raw) as { ts?: number; tracks?: TrackPacket[] };
        if (parsed?.ts && Date.now() - parsed.ts < 10 * 60_000 && Array.isArray(parsed.tracks) && parsed.tracks.length > 0) {
          const nowBoot = Date.now();
          const freshTracks = filterTruthfulDisplayPackets(
            parsed.tracks.filter((t) => {
              const id = String(t[0] || "");
              const ttl = id.startsWith("citizen-")
                ? 5 * 60_000
                : id.startsWith("osint-") || id.startsWith("alert-")
                ? 15 * 60_000
                : 45_000;
              return typeof t[6] === "number" && nowBoot - t[6] <= ttl;
            })
          );
          if (freshTracks.length > 0) {
            return freshTracks;
          }
        }
      }
    } catch {}
    return [];
  });
  const initialBootPacketsRef = useRef<TrackPacket[]>(packets);
  useEffect(() => {
    if (initialBootPacketsRef.current.length > 0 && trackStore.getTrackCount() === 0) {
      trackStore.replaceSnapshot(initialBootPacketsRef.current);
    }
  }, []);
  const [impacts, setImpacts] = useState<ImpactEvent[]>([]);
  const [uncertaintyEvents, setUncertaintyEvents] = useState<ClientUncertaintyEvent[]>([]);
  const [connectionState, setConnectionState] = useState<"idle" | "connecting" | "open" | "closed">(
    "idle"
  );
  const [dataMode, setDataMode] = useState<"ws" | "failover" | "syncing">("syncing");
  const [lastSyncAt, setLastSyncAt] = useState<number>(0);
  const [mapStyleUrl, setMapStyleUrl] = useState(OPENFREEMAP_DARK_STYLE_URL);
  const [pmtilesUrl, setPmtilesUrl] = useState<string>(
    () => (import.meta as any).env?.VITE_PMTILES_URL || ""
  );
  const socketRef = useRef<WebSocket | null>(null);
  const failoverActiveRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectDelayRef = useRef<number>(1500);
  const pollTimerRef = useRef<number | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const fallbackTracksMap = useRef<Map<string, CompactTrackPacket>>(new Map());
  const lastWsFrameAtRef = useRef<number>(0);
  const lastTrackSyncAtRef = useRef<number>(0);
  const lastHttpReconcileAtRef = useRef<number>(0);
  const lastResumeSyncAtRef = useRef<number>(0);
  // Throttle setPackets to avoid React re-rendering on every single WS delta (max ~5x/s)
  const lastSetPacketsTime = useRef<number>(0);
  const lastSessionSaveRef = useRef<number>(0);
  const lastTrackSigRef = useRef<string>("");
  const lastWsResetAtRef = useRef<number>(0);
  const workerPendingSinceRef = useRef<number>(0);
  const pendingPackets = useRef<TrackPacket[] | null>(null);
  const setPacketsThrottleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 600ms React state throttle keeps drawer/cards snappy without 5x/sec full React DOM tree re-renders on old smartphones,
  // while Canvas2D wakes directly via __eyeRadarWakeCanvas at 0ms latency!
  const THROTTLE_MS = 600;

  const throttledSetPackets = (tracks: TrackPacket[], immediate = false) => {
    const cleanTracks = filterTruthfulDisplayPackets(tracks);
    try {
      (window as any).__eyeRadarWakeCanvas?.();
    } catch {}
    const now = Date.now();
    const sig = cleanTracks.map((t) => `${t[0]}:${t[1]}`).join("|");
    const structureChanged = sig !== lastTrackSigRef.current;
    lastTrackSigRef.current = sig;
    if (now - lastSessionSaveRef.current > 3_000 || cleanTracks.length === 0) {
      lastSessionSaveRef.current = now;
      safeStorageSet("eye-radar-tracks-v2", JSON.stringify({ ts: now, tracks: cleanTracks }));
    }
    if (immediate || structureChanged || now - lastSetPacketsTime.current > THROTTLE_MS) {
      lastSetPacketsTime.current = now;
      if (setPacketsThrottleTimer.current) {
        clearTimeout(setPacketsThrottleTimer.current);
        setPacketsThrottleTimer.current = null;
      }
      setPackets(cleanTracks);
    } else {
      pendingPackets.current = cleanTracks;
      if (!setPacketsThrottleTimer.current) {
        setPacketsThrottleTimer.current = setTimeout(() => {
          setPacketsThrottleTimer.current = null;
          if (pendingPackets.current) {
            lastSetPacketsTime.current = Date.now();
            setPackets(pendingPackets.current);
            pendingPackets.current = null;
          }
        }, THROTTLE_MS - (now - lastSetPacketsTime.current));
      }
    }
  };

  useEffect(() => {
    let unmounted = false;

    // Initialize background Web Worker for binary decoding with robust fallback
    try {
      const supportsWorker =
        typeof window !== "undefined" &&
        typeof Worker !== "undefined" &&
        typeof import.meta !== "undefined";
      if (supportsWorker) {
        const worker = new Worker(new URL("../workers/radarWorker.ts", import.meta.url), {
          type: "module"
        });
        worker.onmessage = (e: MessageEvent) => {
          workerPendingSinceRef.current = 0;
          if (unmounted) return;
          const { type, tracks, removedIds, events, expectedSeq, message } = e.data;
          if (type === "TRACKS_UPDATED" && Array.isArray(tracks)) {
            const cleanTracks = filterTruthfulDisplayPackets(tracks as TrackPacket[]);
            // Prevent transient empty flash during the first 1.5s right after a WebSocket RESET
            if (cleanTracks.length === 0 && Date.now() - lastWsResetAtRef.current < 1_500 && trackStore.getTrackCount() > 0) {
              return;
            }
            lastTrackSyncAtRef.current = Date.now();
            trackStore.recordDecoded(cleanTracks.length);
            trackStore.replaceSnapshot(cleanTracks);
            throttledSetPackets(cleanTracks);
          } else if (type === "IMPACTS_UPDATED" && Array.isArray(events)) {
            trackStore.setImpacts(events as ImpactEvent[]);
            setImpacts(events as ImpactEvent[]);
          } else if (type === "RESYNC_NEEDED") {
            if (socketRef.current?.readyState === WebSocket.OPEN) {
              socketRef.current.send(JSON.stringify([8, expectedSeq || 0]));
            }
          } else if (type === "ERROR") {
            console.warn("[worker] decode error reported:", message);
            if (socketRef.current?.readyState === WebSocket.OPEN) {
              socketRef.current.send(JSON.stringify([8, 0]));
            }
          }
        };
        // On worker error terminate cleanly, seed fallback map from trackStore, and request fresh snapshot + HTTP sync
        worker.onerror = (e) => {
          console.warn("[worker] error, falling back to main‑thread decoding", e.message);
          try {
            worker.terminate();
          } catch {}
          workerRef.current = null;
          workerPendingSinceRef.current = 0;
          fallbackTracksMap.current.clear();
          for (const t of trackStore.getAllTracks()) {
            fallbackTracksMap.current.set(t[0], t);
          }
          if (socketRef.current?.readyState === WebSocket.OPEN) {
            try {
              socketRef.current.send(JSON.stringify([8, 0]));
            } catch {}
          }
          void pollFallback(true);
        };
        workerRef.current = worker;
      }
    } catch (e) {
      console.warn("Worker initialization failed", e);
      workerRef.current = null;
    }
    // Helper: read Blob as ArrayBuffer (async)
    const readBlobAsArrayBuffer = (blob: Blob): Promise<ArrayBuffer> => {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
      });
    };

    const CLOUD_WS_URL = "wss://eye-radar.onrender.com/ws";
    const CLOUD_API_BASE = "https://eye-radar.onrender.com";

    const determineWsUrl = (serverConfigUrl?: string): string => {
      if (serverConfigUrl && serverConfigUrl.startsWith("ws")) {
        const isHttps = typeof window !== "undefined" && window.location.protocol === "https:";
        if (isHttps && serverConfigUrl.startsWith("ws://")) {
          return serverConfigUrl.replace("ws://", "wss://");
        }
        return serverConfigUrl;
      }
      return CLOUD_WS_URL;
    };

    const retryNotBefore = new Map<string, number>();
    let pollInFlight = false;
    let pollReqId = 0;
    let lastAuxFetchAt = 0;
    let consecutiveEmptyTargets = 0;
    let retryTimerId: number | null = null;

    const parseRetryAfterMs = (headerVal: string | null): number => {
      if (!headerVal) return 0;
      const secs = Number(headerVal);
      if (Number.isFinite(secs) && secs > 0) return Math.min(60_000, secs * 1000);
      const dateMs = Date.parse(headerVal);
      if (Number.isFinite(dateMs)) return Math.min(60_000, Math.max(0, dateMs - Date.now()));
      return 0;
    };

    const fetchEndpointWithCloudFallback = async (path: string): Promise<Response | null> => {
      const blockedUntil = retryNotBefore.get(path) ?? 0;
      if (Date.now() < blockedUntil) return null;
      try {
        const res = await fetchWithTimeout(path, 6_000, { cache: "no-store" });
        if (res.ok) return res;
        if (res.status === 503 || res.status === 429) {
          const waitMs = parseRetryAfterMs(res.headers.get("retry-after"));
          if (waitMs > 0) retryNotBefore.set(path, Date.now() + waitMs);
        }
      } catch {}
      // Only hit direct Render origin if the Vercel failover route itself failed (network/5xx)
      if (!failoverActiveRef.current) {
        try {
          const res2 = await fetchWithTimeout(`${CLOUD_API_BASE}${path}`, 4_500, { cache: "no-store" });
          if (res2.ok) return res2;
          if (res2.status === 503 || res2.status === 429) {
            const waitMs = parseRetryAfterMs(res2.headers.get("retry-after"));
            if (waitMs > 0) retryNotBefore.set(path, Date.now() + waitMs);
          }
        } catch {}
      }
      return null;
    };

    const pollFallback = async (forceTargets = false): Promise<boolean> => {
      if (unmounted) return false;
      if (!forceTargets && typeof document !== "undefined" && document.hidden) return false;
      if (pollInFlight && !forceTargets) return false;
      pollInFlight = true;
      const myReqId = ++pollReqId;
      const nowPoll = Date.now();
      const wsHealthyAndFresh =
        socketRef.current?.readyState === WebSocket.OPEN &&
        nowPoll - lastTrackSyncAtRef.current < 10_000;
      const dueForPeriodicReconcile = nowPoll - lastHttpReconcileAtRef.current >= (failoverActiveRef.current ? 2_000 : 15_000);
      const shouldFetchTargets = forceTargets || !wsHealthyAndFresh || dueForPeriodicReconcile;
      const shouldFetchAux = forceTargets || nowPoll - lastAuxFetchAt >= (failoverActiveRef.current ? 20_000 : 15_000);
      if (shouldFetchAux) lastAuxFetchAt = nowPoll;
      let syncedTargets = false;

      try {
        // Isolated parallel fetches: a failure in impacts or thermal/uncertainty NEVER blocks live targets!
        const [targetsOutcome, impactsOutcome, uncertaintyOutcome] = await Promise.allSettled([
          shouldFetchTargets ? fetchEndpointWithCloudFallback("/api/targets") : Promise.resolve(null),
          shouldFetchAux ? fetchEndpointWithCloudFallback("/api/impacts") : Promise.resolve(null),
          shouldFetchAux ? fetchEndpointWithCloudFallback("/api/uncertainty-events") : Promise.resolve(null)
        ]);

        if (unmounted || myReqId !== pollReqId) return false;

        if (targetsOutcome.status === "fulfilled" && targetsOutcome.value) {
          try {
            const data = (await targetsOutcome.value.json()) as TargetApiResponse & { failoverActive?: boolean };
            if (Array.isArray(data.tracks)) {
              syncedTargets = true;
              const isFailoverPayload = Boolean(data.failoverActive);
              if (data.tracks.length === 0 && isFailoverPayload && trackStore.getAllTracks().length > 0 && consecutiveEmptyTargets < 1) {
                consecutiveEmptyTargets += 1;
              } else {
                consecutiveEmptyTargets = 0;
                failoverActiveRef.current = isFailoverPayload;
                const syncNow = Date.now();
                setLastSyncAt(syncNow);
                if (isFailoverPayload) {
                  setDataMode("failover");
                } else if (socketRef.current?.readyState === WebSocket.OPEN) {
                  setDataMode("ws");
                } else {
                  setDataMode("failover");
                }
                const converted: TrackPacket[] = data.tracks.map((t) => {
                  const isTextual =
                    t.dataCategory === "osint_message" ||
                    t.dataCategory === "unverified_report" ||
                    t.id.startsWith("osint-") ||
                    t.id.startsWith("citizen-");
                  const resolvedHeading = isTextual
                    ? (typeof t.measuredHeading === "number" && Number.isFinite(t.measuredHeading)
                        ? t.measuredHeading
                        : typeof t.heading === "number" && t.heading >= 0
                        ? t.heading
                        : -1)
                    : t.heading;
                  return [
                    t.id,
                    t.type,
                    t.lat,
                    t.lon,
                    resolvedHeading,
                    t.speed,
                    t.timestamp,
                    t.confidence,
                    t.uncertaintyRadius,
                    t.threatLevel as ThreatLevel | undefined,
                    t.altitude,
                    t.model,
                    t.callsign
                  ];
                });
                const cleanConverted = filterTruthfulDisplayPackets(converted);
                lastTrackSyncAtRef.current = Date.now();
                lastHttpReconcileAtRef.current = lastTrackSyncAtRef.current;
                trackStore.replaceSnapshot(cleanConverted);
                for (const t of data.tracks) {
                  // Zero trailing history lines stored or rendered behind drones
                  if (t.type === "uav" || t.type === "fpv") continue;
                  if (Array.isArray(t.measuredHistory) && t.measuredHistory.length >= 2) {
                    trackStore.seedTrail(
                      t.id,
                      t.measuredHistory.map(([hLat, hLon]) => [hLat, hLon] as [number, number])
                    );
                  }
                }
                throttledSetPackets(cleanConverted, true);
                const nowSave = Date.now();
                if (nowSave - lastSessionSaveRef.current > 3_000 || cleanConverted.length === 0) {
                  lastSessionSaveRef.current = nowSave;
                  safeStorageSet("eye-radar-tracks-v2", JSON.stringify({ ts: nowSave, tracks: cleanConverted }));
                }
              }
            }
          } catch {}
        }

        if (impactsOutcome.status === "fulfilled" && impactsOutcome.value) {
          try {
            const impactData = (await impactsOutcome.value.json()) as { events?: ImpactEvent[] };
            if (Array.isArray(impactData.events)) {
              trackStore.setImpacts(impactData.events);
              setImpacts(impactData.events);
            }
          } catch {}
        }

        if (uncertaintyOutcome.status === "fulfilled" && uncertaintyOutcome.value) {
          try {
            const uData = (await uncertaintyOutcome.value.json()) as { events?: ClientUncertaintyEvent[] };
            if (Array.isArray(uData.events)) {
              trackStore.setUncertaintyEvents(uData.events);
              setUncertaintyEvents(uData.events);
            }
          } catch {}
        }

        return syncedTargets;
      } finally {
        if (myReqId === pollReqId) {
          pollInFlight = false;
        }
      }
    };

    const detachAndCloseSocket = (sock: WebSocket | null) => {
      if (!sock) return;
      try {
        sock.onopen = null;
        sock.onclose = null;
        sock.onerror = null;
        sock.onmessage = null;
        sock.close();
      } catch {}
    };

    let activeWsUrl = determineWsUrl();
    let configSynced = false;

    const connect = (overrideUrl?: string) => {
      if (unmounted) return;
      setConnectionState("connecting");

      const wsUrl = overrideUrl || activeWsUrl;

      // Load /api/config in parallel without delaying initial WebSocket handshake by 400-800ms!
      if (!configSynced) {
        configSynced = true;
        void fetchWithTimeout("/api/config", 4000)
          .then((response) => (response.ok ? (response.json() as Promise<ConfigResponse & { failoverActive?: boolean }>) : null))
          .then((config) => {
            if (unmounted) return;
            if (!config) {
              configSynced = false;
              return;
            }
            if (config.mapStyleUrl) setMapStyleUrl(config.mapStyleUrl);
            if (config.pmtilesUrl) setPmtilesUrl(config.pmtilesUrl);
            if (config.failoverActive || !config.wsUrl) {
              failoverActiveRef.current = true;
              setDataMode("failover");
              reconnectDelayRef.current = 45_000;
              detachAndCloseSocket(socketRef.current);
              socketRef.current = null;
              return;
            }
            failoverActiveRef.current = false;
            const resolved = determineWsUrl(config.wsUrl);
            if (resolved !== activeWsUrl) {
              activeWsUrl = resolved;
              detachAndCloseSocket(socketRef.current);
              socketRef.current = null;
              connect(resolved);
            }
          })
          .catch(() => {
            configSynced = false;
          });
      }

      if (failoverActiveRef.current && !overrideUrl) {
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => {
          configSynced = false;
          void connect();
        }, 60_000);
        return;
      }

      try {
        if (socketRef.current) {
          detachAndCloseSocket(socketRef.current);
          socketRef.current = null;
        }
        const socket = new WebSocket(wsUrl);
        socket.binaryType = "arraybuffer";
        socketRef.current = socket;

        socket.onopen = () => {
          if (unmounted || socketRef.current !== socket) return;
          failoverActiveRef.current = false;
          reconnectDelayRef.current = 1500;
          lastWsFrameAtRef.current = Date.now();
          setConnectionState("open");
          setDataMode("ws");
          setLastSyncAt(Date.now());
          fallbackTracksMap.current.clear();
          try {
            lastWsResetAtRef.current = Date.now();
            workerRef.current?.postMessage({ type: "RESET" });
            socket.send(JSON.stringify([8, 0]));
          } catch {}
          void pollFallback(true);
        };

        socket.onclose = () => {
          if (unmounted || socketRef.current !== socket) return;
          socketRef.current = null;
          setConnectionState("closed");
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          // True exponential backoff: 1.5s -> 3s -> 6s -> 12s -> capped at 15s (or 60s in active HTTP failover mode)
          const capMs = failoverActiveRef.current ? 60_000 : 15_000;
          const delay = failoverActiveRef.current ? 60_000 : reconnectDelayRef.current;
          reconnectDelayRef.current = Math.min(delay * 2, capMs);
          if (failoverActiveRef.current) {
            configSynced = false;
          }
          reconnectTimerRef.current = window.setTimeout(connect, delay);
        };

        socket.onerror = () => {
          if (unmounted || socketRef.current !== socket) return;
          try {
            socket.close();
          } catch {}
        };

        socket.onmessage = (event: MessageEvent) => {
          if (unmounted || socketRef.current !== socket) return;
          lastWsFrameAtRef.current = Date.now();

          const processBinaryPayload = (buffer: ArrayBuffer) => {
            if (buffer.byteLength < 4) return;
            const view = new DataView(buffer);
            const magic = view.getUint16(0, true);
            if (magic !== BINARY_MAGIC) return;
            const version = view.getUint8(2);
            if (version !== PROTOCOL_VERSION) {
              console.warn(`[ws] Incompatible binary protocol version: ${version} (expected ${PROTOCOL_VERSION}), requesting resync fallback`);
              if (socketRef.current?.readyState === WebSocket.OPEN) {
                socketRef.current.send(JSON.stringify([8, 0]));
              }
              return;
            }
            const kind = view.getUint8(3);

            if (workerRef.current) {
              // Watchdog: if mobile WebView worker stalls > 1500ms without replying, terminate & decode on main thread
              if (workerPendingSinceRef.current > 0 && Date.now() - workerPendingSinceRef.current > 1500) {
                try {
                  workerRef.current.terminate();
                } catch {}
                workerRef.current = null;
                workerPendingSinceRef.current = 0;
                fallbackTracksMap.current.clear();
                for (const t of trackStore.getAllTracks()) {
                  fallbackTracksMap.current.set(t[0], t);
                }
                if (socketRef.current?.readyState === WebSocket.OPEN) {
                  try {
                    socketRef.current.send(JSON.stringify([8, 0]));
                  } catch {}
                }
              } else {
                // Only arm worker watchdog when actually posting a message that triggers a reply/ACK
                if (kind === 0x00 || kind === 0x01) {
                  workerPendingSinceRef.current = workerPendingSinceRef.current || Date.now();
                  workerRef.current.postMessage({ type: "PROCESS_BINARY", buffer }, [buffer]);
                } else if (kind === 0x02) {
                  workerPendingSinceRef.current = workerPendingSinceRef.current || Date.now();
                  workerRef.current.postMessage({ type: "PROCESS_IMPACTS", buffer }, [buffer]);
                }
                return;
              }
            }

            // Main-thread fallback if Web Worker is disabled
            if (kind === 0x00 || kind === 0x01) {
              const decoded = decodeBinaryTracks(buffer, fallbackTracksMap.current);
              if (decoded.kind === 0x00) {
                fallbackTracksMap.current.clear();
              }
              for (const t of decoded.tracks) {
                fallbackTracksMap.current.set(t[0], t);
              }
              for (const rid of decoded.removedIds) {
                fallbackTracksMap.current.delete(rid);
              }
              const activeTracks = filterTruthfulDisplayPackets(Array.from(fallbackTracksMap.current.values()));
              lastTrackSyncAtRef.current = Date.now();
              trackStore.recordDecoded(activeTracks.length);
              trackStore.replaceSnapshot(activeTracks);
              // Snapshots → immediate update; deltas → throttled
              throttledSetPackets(activeTracks, decoded.kind === 0x00);
            } else if (kind === 0x02) {
              const decoded = decodeBinaryImpacts(buffer);
              trackStore.setImpacts(decoded.events);
              setImpacts(decoded.events);
            }
          };

          // 1. Binary payload (High performance, low bandwidth)
          if (event.data instanceof ArrayBuffer) {
            processBinaryPayload(event.data);
            return;
          }

          // 1b. Mobile WebView Blob payload
          if (event.data instanceof Blob) {
            readBlobAsArrayBuffer(event.data)
              .then((buf) => {
                if (!unmounted && socketRef.current === socket) processBinaryPayload(buf);
              })
              .catch((err) => {
                console.warn("[ws] Failed to read Blob frame", err);
              });
            return;
          }

          // 2. Legacy JSON fallback
          if (typeof event.data === "string") {
            try {
              const parsed = JSON.parse(event.data);
              const kind = parsed[0];
              const payload = parsed[2];

              if (kind === 0 && Array.isArray(payload)) {
                const cleanJson = filterTruthfulDisplayPackets(payload as TrackPacket[]);
                lastTrackSyncAtRef.current = Date.now();
                trackStore.replaceSnapshot(cleanJson);
                throttledSetPackets(cleanJson, true); // JSON kind=0 is snapshot
              } else if (kind === 2 && Array.isArray(payload)) {
                trackStore.setImpacts(payload);
                setImpacts(payload);
              } else if (kind === 3 && Array.isArray(payload)) {
                trackStore.setUncertaintyEvents(payload);
                setUncertaintyEvents(payload);
              } else if (kind === 9 && parsed[3] !== "pong") {
                // Reply to server heartbeat ping so the connection stays alive permanently
                if (socketRef.current?.readyState === WebSocket.OPEN) {
                  socketRef.current.send(JSON.stringify([9, Number(parsed[1]) || Date.now(), "pong"]));
                }
              }
            } catch {}
          }
        };
      } catch {
        if (!unmounted) {
          setConnectionState("closed");
          reconnectTimerRef.current = window.setTimeout(connect, 4000);
        }
      }
    };

    const handleResumeSync = () => {
      if (unmounted) return;
      const nowResume = Date.now();
      if (nowResume - lastResumeSyncAtRef.current < 1_500) {
        return;
      }
      lastResumeSyncAtRef.current = nowResume;
      const ws = socketRef.current;
      const wsFresh = ws && ws.readyState === WebSocket.OPEN && Date.now() - lastWsFrameAtRef.current < 12_000;
      if (wsFresh) {
        // App returned from background on a healthy socket: request fresh binary snapshot immediately
        try {
          ws.send(JSON.stringify([8, 0]));
        } catch {}
      } else {
        // Closed or half-open mobile zombie socket: tear down and reconnect immediately
        detachAndCloseSocket(ws);
        socketRef.current = null;
        void connect();
      }
      // Always pull an immediate HTTP snapshot on foreground resume so live targets appear in < 400ms
      void pollFallback(true);
    };

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        handleResumeSync();
      }
    };

    const handleOnline = () => {
      if (unmounted) return;
      reconnectDelayRef.current = 1500;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
        detachAndCloseSocket(socketRef.current);
        socketRef.current = null;
        void connect();
      }
      void pollFallback(true);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    const tgWebApp = (typeof window !== "undefined" ? (window as any).Telegram?.WebApp : undefined) as
      | { onEvent?: (e: string, cb: () => void) => void; offEvent?: (e: string, cb: () => void) => void }
      | undefined;
    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
      window.addEventListener("focus", handleResumeSync);
      window.addEventListener("pageshow", handleResumeSync);
    }
    tgWebApp?.onEvent?.("activated", handleResumeSync);

    const startupRetryTimers: number[] = [];
    void connect();
    void pollFallback(true).then((synced) => {
      if (unmounted || synced) return;
      for (const delayMs of [1500, 3000, 5000]) {
        const tid = window.setTimeout(() => {
          if (unmounted || lastTrackSyncAtRef.current > 0) return;
          void pollFallback(true);
        }, delayMs);
        startupRetryTimers.push(tid);
      }
    });
    pollTimerRef.current = window.setInterval(() => {
      const ws = socketRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastWsFrameAtRef.current > 20_000) {
        // Half-open zombie WebSocket watchdog: force clean reconnect + HTTP sync so autonomous updates never stall
        detachAndCloseSocket(ws);
        socketRef.current = null;
        void connect();
        void pollFallback(true);
        return;
      }
      void pollFallback(false).then((synced) => {
        if (!synced && !unmounted && failoverActiveRef.current && retryTimerId === null) {
          retryTimerId = window.setTimeout(() => {
            retryTimerId = null;
            if (!unmounted) void pollFallback(true);
          }, 2_500);
        }
      });
    }, 1_500);

    // Periodic telemetry reporting to server (skip while backgrounded or in HTTP failover mode to save free invocations & battery)
    const telemetryInterval = setInterval(() => {
      if (unmounted || failoverActiveRef.current || (typeof document !== "undefined" && document.hidden)) return;
      try {
        const metrics = trackStore.getClientMetrics();
        fetch("/api/diagnostics/client", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(metrics)
        }).catch(() => {});
      } catch {}
    }, 10_000);

    return () => {
      unmounted = true;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("focus", handleResumeSync);
        window.removeEventListener("pageshow", handleResumeSync);
      }
      tgWebApp?.offEvent?.("activated", handleResumeSync);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (retryTimerId !== null) {
        clearTimeout(retryTimerId);
        retryTimerId = null;
      }
      if (setPacketsThrottleTimer.current) {
        clearTimeout(setPacketsThrottleTimer.current);
        setPacketsThrottleTimer.current = null;
      }
      for (const tid of startupRetryTimers) clearTimeout(tid);
      clearInterval(telemetryInterval);
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
      detachAndCloseSocket(socketRef.current);
      socketRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!location || !socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      socketRef.current.send(
        JSON.stringify([
          0,
          userId,
          location.lat,
          location.lon,
          location.accuracy,
          location.timestamp,
          trustScore,
          flags.join("|")
        ])
      );
    } catch {}
  }, [connectionState, flags, location, trustScore, userId]);

  return useMemo(
    () => ({
      packets,
      impacts,
      uncertaintyEvents,
      connectionState,
      dataMode,
      lastSyncAt,
      mapStyleUrl,
      pmtilesUrl
    }),
    [connectionState, dataMode, impacts, lastSyncAt, mapStyleUrl, packets, pmtilesUrl, uncertaintyEvents]
  );
};
