/**
 * Honest host telemetry — real OS CPU/RAM, optional GPU adapter label,
 * never invent VRAM totals or mesh IPs (game parity: adapter-or-omit).
 */

import os from 'node:os';

export type TelemetrySource = 'server_host' | 'agent_push' | 'office_herdr';

export interface PushedHostTelemetry {
  hostName: string;
  cpuPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  gpuPercent?: number;
  vramUsedGb?: number;
  vramTotalGb?: number;
  meshIp?: string;
  gpuBackendLabel?: string;
  receivedAt: number;
}

export interface HonestHostTelemetry {
  hostName: string;
  meshProtocol: string;
  /** Present only when live ingest / Office provided it — never a cosmetic filler. */
  meshIp?: string;
  cpuPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  /** Omitted unless a fresh agent push / Office herdr row supplies GPU %. */
  gpuPercent?: number;
  vramUsedGb?: number;
  vramTotalGb?: number;
  /** Browser/WebGPU or pushed adapter string, e.g. "WebGL (ANGLE)". */
  gpuBackendLabel?: string;
  uptimeSeconds: number;
  connectedPeers: number;
  timestamp: number;
  telemetrySource: TelemetrySource;
  /** Mission Control LIVE badge input. */
  liveStatus: 'live_office' | 'live_ingest' | 'local';
}

const PUSH_FRESH_MS = 5 * 60 * 1000;

export function buildHonestHostTelemetry(opts: {
  pushed?: PushedHostTelemetry | null;
  connectedPeers: number;
  officeLive?: boolean;
  gpuBackendLabel?: string | null;
}): HonestHostTelemetry {
  const now = Date.now();
  const pushedFresh =
    opts.pushed && now - opts.pushed.receivedAt < PUSH_FRESH_MS ? opts.pushed : null;

  if (pushedFresh) {
    return {
      hostName: pushedFresh.hostName,
      meshProtocol: 'Live Agent Push',
      meshIp: pushedFresh.meshIp?.trim() || undefined,
      cpuPercent: pushedFresh.cpuPercent,
      ramUsedGb: pushedFresh.ramUsedGb,
      ramTotalGb: pushedFresh.ramTotalGb,
      gpuPercent:
        typeof pushedFresh.gpuPercent === 'number' ? pushedFresh.gpuPercent : undefined,
      vramUsedGb:
        typeof pushedFresh.vramUsedGb === 'number' ? pushedFresh.vramUsedGb : undefined,
      vramTotalGb:
        typeof pushedFresh.vramTotalGb === 'number' && pushedFresh.vramTotalGb > 0
          ? pushedFresh.vramTotalGb
          : undefined,
      gpuBackendLabel: pushedFresh.gpuBackendLabel || opts.gpuBackendLabel || undefined,
      uptimeSeconds: Math.round(os.uptime()),
      connectedPeers: Math.max(0, opts.connectedPeers),
      timestamp: now,
      telemetrySource: 'agent_push',
      liveStatus: opts.officeLive ? 'live_office' : 'live_ingest',
    };
  }

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const load = os.loadavg()[0] || 0;
  const cpuCores = Math.max(1, os.cpus().length);
  const cpuPercent = Math.min(98, Math.max(1, Math.round((load / cpuCores) * 100)));

  return {
    hostName: os.hostname() || 'blackboard-host',
    meshProtocol: 'Same-Origin WS/SSE',
    // No invented mesh IP — omit unless live.
    cpuPercent,
    ramUsedGb: Number((usedMem / 1024 ** 3).toFixed(1)),
    ramTotalGb: Number((totalMem / 1024 ** 3).toFixed(1)),
    // GPU / VRAM omitted — no seed-derived filler.
    gpuBackendLabel: opts.gpuBackendLabel || undefined,
    uptimeSeconds: Math.round(os.uptime()),
    connectedPeers: Math.max(0, opts.connectedPeers),
    timestamp: now,
    telemetrySource: 'server_host',
    liveStatus: opts.officeLive ? 'live_office' : 'local',
  };
}

/** Optional browser adapter string (name only) — never invents VRAM. */
export function detectBrowserGpuLabel(
  navigatorLike?: { gpu?: unknown; userAgent?: string } | null,
): string | undefined {
  if (!navigatorLike) return undefined;
  if (navigatorLike.gpu) return 'WebGPU';
  return undefined;
}
