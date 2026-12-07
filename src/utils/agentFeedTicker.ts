import type { UnifiedFeedEvent } from '../types/blackboard';
import { DEFAULT_BRIDGE_URL, type BridgeMessage } from './agentBridge';

function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return /^(localhost|127\.0\.0\.1)$/i.test(origin);
  }
}

/**
 * Resolves the smartest default bridge URL for the current runtime:
 * - If VITE_BRIDGE_URL is explicitly configured, always honor it.
 * - On local loopback (happy path for Office + Levi), default to the local Rust
 *   bridge at 127.0.0.1:8787 — Google GIS is the only user handshake; no pair-token paste.
 * - On a remote / hosted origin (Cloud Run, phone off-LAN), default to the built-in
 *   same-origin `/v1` bridge so mixed-content to localhost:8787 is avoided; use a
 *   deep-link / QR (or explicit VITE_BRIDGE_URL) for remote Office fallback.
 */
export function resolveDefaultBridgeUrl(
  envBridgeUrl: string | undefined,
  windowOrigin: string | undefined,
): string {
  const explicit = (envBridgeUrl || '').trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const origin = (windowOrigin || '').trim();
  if (origin && /^https?:\/\//i.test(origin) && !isLoopbackOrigin(origin)) {
    return origin.replace(/\/+$/, '');
  }
  return DEFAULT_BRIDGE_URL;
}

/**
 * Computes strictly new bridge messages (preserving chronological order and idempotent deduplication).
 */
export function diffNewBridgeMessages(
  existing: BridgeMessage[],
  incoming: BridgeMessage[],
): { merged: BridgeMessage[]; added: BridgeMessage[] } {
  const seen = new Set(existing.map((m) => m.id));
  const added: BridgeMessage[] = [];
  for (const msg of incoming) {
    if (!seen.has(msg.id)) {
      seen.add(msg.id);
      added.push(msg);
    }
  }
  if (added.length === 0) {
    return { merged: existing, added: [] };
  }
  const merged = [...existing, ...added].sort((a, b) => a.createdAt - b.createdAt);
  return { merged, added };
}

/**
 * Converts a live bridge message into a normalized UnifiedFeedEvent so external bridge
 * turns tick automatically into the main Issues / Mission Control activity feed.
 */
export function bridgeMessageToFeedEvent(
  msg: BridgeMessage,
  opts: {
    sessionId: string;
    agentName: string;
    projectId: string;
  },
): UnifiedFeedEvent {
  const cleanSnippet = msg.content.replace(/\s+/g, ' ').trim().slice(0, 140);
  const ticketMatch = msg.content.match(/\b([A-Z]{2,6}-\d{1,5})\b/);
  return {
    id: `bridge-turn-${msg.id}`,
    stream: 'agent_inbox',
    eventType: msg.role === 'user' ? 'agent.prompt' : 'agent.turn',
    projectId: opts.projectId || 'proj-offc',
    ticketKey: ticketMatch ? ticketMatch[1] : undefined,
    actor: msg.role === 'user' ? 'You (Operator)' : opts.agentName,
    summary: `[${opts.sessionId.slice(0, 12)}] ${cleanSnippet}`,
    timestamp: msg.createdAt,
    source: 'live',
    agentSource: msg.role === 'user' ? 'operator' : 'bridge-session',
  };
}

/**
 * Computes exponential backoff delay (capped at 30s) when auto-poll hits transient failures.
 */
export function computePollBackoffMs(baseIntervalMs: number, consecutiveErrors: number): number {
  const safeBase = Math.max(1500, Math.min(30_000, baseIntervalMs));
  if (consecutiveErrors <= 0) return safeBase;
  return Math.min(30_000, safeBase * Math.pow(2, Math.min(4, consecutiveErrors)));
}
