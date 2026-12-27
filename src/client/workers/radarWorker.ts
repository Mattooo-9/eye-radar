import {
  decodeBinaryTracks,
  decodeBinaryImpacts
} from "../../common/binaryCodec.js";
import type { CompactTrackPacket } from "../../server/domain/types.js";

interface WorkerScope {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((event: MessageEvent) => void) | null;
}
const ctx: WorkerScope = self as unknown as WorkerScope;

const tracksMap = new Map<string, CompactTrackPacket>();
const trackSeenAt = new Map<string, number>();
let lastSequence = 0;

function pruneStaleWorkerTracks(now: number): void {
  for (const [id, lastSeen] of trackSeenAt.entries()) {
    const ttl = id.startsWith("citizen-") ? 5 * 60_000 : 75_000;
    if (now - lastSeen > ttl) {
      tracksMap.delete(id);
      trackSeenAt.delete(id);
    }
  }
}

ctx.onmessage = (event: MessageEvent) => {
  if (!event?.data || typeof event.data !== "object") return;
  const { type, buffer } = event.data as { type?: string; buffer?: unknown };

  if (type === "RESET") {
    tracksMap.clear();
    trackSeenAt.clear();
    lastSequence = 0;
    return;
  }

  if (type === "PROCESS_BINARY" && buffer instanceof ArrayBuffer) {
    try {
      const now = Date.now();
      const decoded = decodeBinaryTracks(buffer, tracksMap);

      // Check sequence gap AND reject duplicate deltas (ACK duplicate so watchdog never kills a healthy worker)
      if (decoded.kind !== 0x00 && lastSequence > 0) {
        if (decoded.seq === lastSequence) {
          ctx.postMessage({ type: "ACK", seq: decoded.seq });
          return;
        }
        if (decoded.seq > lastSequence + 1 || decoded.seq < lastSequence) {
          ctx.postMessage({
            type: "RESYNC_NEEDED",
            expectedSeq: decoded.seq < lastSequence ? 0 : lastSequence + 1,
            receivedSeq: decoded.seq
          });
          return;
        }
      }

      if (decoded.kind === 0x00) {
        // Snapshot: replace map cleanly
        tracksMap.clear();
        trackSeenAt.clear();
        for (const t of decoded.tracks) {
          tracksMap.set(t[0], t);
          trackSeenAt.set(t[0], now);
        }
        lastSequence = decoded.seq;
      } else {
        // Validate BEFORE mutating so an incomplete delta never silently diverges worker state
        for (const t of decoded.tracks) {
          if (!tracksMap.has(t[0]) && ((t[2] === 0 && t[3] === 0) || (t[1] === "unknown" && !t[11]))) {
            ctx.postMessage({ type: "RESYNC_NEEDED", expectedSeq: 0, receivedSeq: decoded.seq });
            return;
          }
        }
        for (const t of decoded.tracks) {
          tracksMap.set(t[0], t);
          trackSeenAt.set(t[0], now);
        }
        for (const rid of decoded.removedIds) {
          tracksMap.delete(rid);
          trackSeenAt.delete(rid);
        }
        lastSequence = decoded.seq;
      }

      pruneStaleWorkerTracks(now);

      ctx.postMessage({
        type: "TRACKS_UPDATED",
        tracks: Array.from(tracksMap.values()),
        seq: decoded.seq,
        timestamp: decoded.timestamp,
        removedIds: decoded.removedIds
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (
        err instanceof RangeError ||
        message.includes("Incompatible binary protocol version") ||
        message.includes("Invalid binary packet") ||
        message.includes("Truncated binary string")
      ) {
        ctx.postMessage({
          type: "RESYNC_NEEDED",
          expectedSeq: 0
        });
      }
      ctx.postMessage({
        type: "ERROR",
        message
      });
    }
    return;
  }

  if (type === "PROCESS_IMPACTS" && buffer instanceof ArrayBuffer) {
    try {
      const decoded = decodeBinaryImpacts(buffer);
      ctx.postMessage({
        type: "IMPACTS_UPDATED",
        events: decoded.events,
        timestamp: decoded.timestamp
      });
    } catch (err) {
      ctx.postMessage({
        type: "ERROR",
        message: err instanceof Error ? err.message : String(err)
      });
    }
  }
};
