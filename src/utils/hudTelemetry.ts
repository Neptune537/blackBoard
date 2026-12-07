export type HudCoreState = 'standby' | 'processing' | 'alert' | 'offline' | 'linked';

export interface RadialGaugeMetrics {
  circumference: number;
  dashOffset: number;
  clampedPercent: number;
}

export function computeRadialGauge(percent: number, radius: number): RadialGaugeMetrics {
  const safeRadius = Math.max(1, radius);
  const clampedPercent = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const circumference = 2 * Math.PI * safeRadius;
  const dashOffset = circumference * (1 - clampedPercent / 100);
  return {
    circumference: Number(circumference.toFixed(2)),
    dashOffset: Number(dashOffset.toFixed(2)),
    clampedPercent: Math.round(clampedPercent),
  };
}

export function deriveHudCoreState(params: {
  isOffline: boolean;
  isBusy: boolean;
  pendingGates: number;
  bridgeConnected: boolean;
}): {
  state: HudCoreState;
  label: string;
  sublabel: string;
} {
  if (params.isOffline) {
    return {
      state: 'offline',
      label: 'OFFLINE CACHE',
      sublabel: 'LOCAL QUEUE ARMED',
    };
  }
  if (params.isBusy) {
    return {
      state: 'processing',
      label: 'SYNTHESIZING',
      sublabel: 'AGENT PIPELINE ACTIVE',
    };
  }
  if (params.pendingGates > 0) {
    return {
      state: 'alert',
      label: 'GATE PENDING',
      sublabel: `${params.pendingGates} SIGNATURE${params.pendingGates === 1 ? '' : 'S'} REQUIRED`,
    };
  }
  if (params.bridgeConnected) {
    return {
      state: 'linked',
      label: 'BRIDGE LINKED',
      sublabel: 'OFFICE LIVE CHANNEL ACTIVE',
    };
  }
  return {
    state: 'standby',
    label: 'CORE NOMINAL',
    sublabel: 'AWAITING VOICE OR SKETCH',
  };
}

export function formatHudClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
