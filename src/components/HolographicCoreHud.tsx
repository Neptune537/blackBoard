import React, { useEffect, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronUp,
  LogIn,
  Mic,
  PenTool,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import type { HostTelemetry } from '../types/blackboard';
import type { ActiveBridgeState } from './AgentBridgePanel';
import {
  computeRadialGauge,
  deriveHudCoreState,
  formatHudClock,
} from '../utils/hudTelemetry';

interface HolographicCoreHudProps {
  agentName: string;
  telemetry: HostTelemetry | null;
  isOffline: boolean;
  isBusy: boolean;
  pendingGateCount: number;
  openTicketCount: number;
  blockedTicketCount: number;
  runningMissionCount: number;
  avatarCount: number;
  bridgeState: ActiveBridgeState;
  docked: boolean;
  onToggleDock: () => void;
  onOpenCommand: () => void;
  onOpenGoogleAuth: () => void;
  onJumpToMissions: () => void;
  onJumpToBoard: () => void;
  onJumpToSpatial: () => void;
}

const RadialArcDial: React.FC<{
  label: string;
  percent: number;
  detail: string;
  tone?: 'cyan' | 'amber' | 'crimson';
}> = ({ label, percent, detail, tone = 'cyan' }) => {
  const radius = 28;
  const { circumference, dashOffset, clampedPercent } = computeRadialGauge(percent, radius);
  const strokeColor =
    tone === 'crimson' ? '#FF3B5C' : tone === 'amber' ? '#FFB020' : '#00E5FF';
  const textColor =
    tone === 'crimson'
      ? 'text-rose-400'
      : tone === 'amber'
        ? 'text-amber-300'
        : 'text-cyan-200';

  return (
    <div className="flex items-center gap-3">
      <div className="relative w-16 h-16 shrink-0">
        <svg viewBox="0 0 72 72" className="w-16 h-16 -rotate-90" aria-hidden="true">
          <circle
            cx="36"
            cy="36"
            r={radius}
            fill="none"
            stroke="rgba(0, 212, 255, 0.14)"
            strokeWidth="4"
          />
          <circle
            cx="36"
            cy="36"
            r={radius - 6}
            fill="none"
            stroke="rgba(0, 212, 255, 0.12)"
            strokeWidth="1"
            strokeDasharray="2 4"
          />
          <circle
            cx="36"
            cy="36"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="4"
            strokeLinecap="butt"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <div
          className={`absolute inset-0 flex items-center justify-center font-mono tabular-nums text-xs font-semibold ${textColor}`}
        >
          {clampedPercent}%
        </div>
      </div>
      <div className="min-w-0">
        <div className="hud-heading text-[11px] font-semibold text-cyan-300/80">{label}</div>
        <div className="font-mono tabular-nums text-xs text-cyan-50 truncate mt-0.5">{detail}</div>
      </div>
    </div>
  );
};

const SegmentedMeterBar: React.FC<{
  label: string;
  valueText: string;
  percent: number;
  tone?: 'cyan' | 'amber';
}> = ({ label, valueText, percent, tone = 'cyan' }) => {
  const segments = 14;
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * segments);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
        <span className="text-cyan-300/75 uppercase tracking-wider">{label}</span>
        <span className="text-cyan-100">{valueText}</span>
      </div>
      <div className="grid grid-cols-14 gap-0.5 h-1.5" aria-hidden="true">
        {Array.from({ length: segments }).map((_, idx) => (
          <div
            key={idx}
            className={
              idx < filled
                ? tone === 'amber'
                  ? 'bg-amber-400/90'
                  : 'bg-cyan-400/90'
                : 'bg-cyan-950/70'
            }
          />
        ))}
      </div>
    </div>
  );
};

export const HolographicCoreHud: React.FC<HolographicCoreHudProps> = ({
  agentName,
  telemetry,
  isOffline,
  isBusy,
  pendingGateCount,
  openTicketCount,
  blockedTicketCount,
  runningMissionCount,
  avatarCount,
  bridgeState,
  docked,
  onToggleDock,
  onOpenCommand,
  onOpenGoogleAuth,
  onJumpToMissions,
  onJumpToBoard,
  onJumpToSpatial,
}) => {
  const [clockText, setClockText] = useState<string>(() => formatHudClock(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => setClockText(formatHudClock(new Date())), 1000);
    return () => window.clearInterval(id);
  }, []);

  const gpuKnown = typeof telemetry?.gpuPercent === 'number';
  const gpuPercent = gpuKnown ? telemetry!.gpuPercent! : 0;
  const ramPercent =
    telemetry && telemetry.ramTotalGb > 0
      ? Math.round((telemetry.ramUsedGb / telemetry.ramTotalGb) * 100)
      : 0;
  const vramKnown =
    typeof telemetry?.vramUsedGb === 'number' &&
    typeof telemetry?.vramTotalGb === 'number' &&
    telemetry.vramTotalGb > 0;
  const vramPercent = vramKnown
    ? Math.round((telemetry!.vramUsedGb! / telemetry!.vramTotalGb!) * 100)
    : 0;
  const cpuPercent = telemetry?.cpuPercent ?? 0;
  const liveBadge =
    telemetry?.liveStatus === 'live_office'
      ? 'LIVE · office'
      : telemetry?.liveStatus === 'live_ingest' || telemetry?.telemetrySource === 'agent_push'
        ? 'LIVE · ingest'
        : 'LOCAL';

  const coreState = deriveHudCoreState({
    isOffline,
    isBusy,
    pendingGates: pendingGateCount,
    bridgeConnected: Boolean(bridgeState.session),
  });

  const ringStrokePrimary =
    coreState.state === 'alert' || coreState.state === 'offline' ? '#FFB020' : '#00E5FF';
  const ringStrokeSecondary =
    coreState.state === 'alert' || coreState.state === 'offline'
      ? 'rgba(255, 176, 32, 0.35)'
      : 'rgba(0, 229, 255, 0.32)';

  const signedInIdentity =
    bridgeState.auth?.email || bridgeState.auth?.name || null;

  // Docked mode: sleek single-row holographic telemetry & core strip
  if (docked) {
    return (
      <section
        aria-label="Docked Holographic AI Core"
        className="hud-panel px-4 py-2.5 flex flex-wrap items-center justify-between gap-4"
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenCommand}
            aria-label={`Activate ${agentName} command core`}
            className="relative w-10 h-10 shrink-0 flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded-full"
          >
            <svg viewBox="0 0 64 64" className="w-10 h-10" aria-hidden="true">
              <circle
                cx="32"
                cy="32"
                r="28"
                fill="none"
                stroke={ringStrokeSecondary}
                strokeWidth="1.5"
                strokeDasharray="10 6"
                className="hud-spin-slow"
              />
              <circle
                cx="32"
                cy="32"
                r="20"
                fill="none"
                stroke={ringStrokePrimary}
                strokeWidth="2"
                strokeDasharray="24 12"
                className="hud-spin-reverse"
              />
              <circle
                cx="32"
                cy="32"
                r="8"
                fill={ringStrokePrimary}
                fillOpacity="0.28"
                stroke={ringStrokePrimary}
                strokeWidth="1.5"
                className="hud-core-pulse"
              />
            </svg>
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="hud-heading font-bold text-cyan-100 tracking-widest">
                {agentName}
              </span>
              <span className="text-cyan-700" aria-hidden="true">·</span>
              <span
                className={`font-mono text-[11px] ${
                  coreState.state === 'alert' || coreState.state === 'offline'
                    ? 'text-amber-300'
                    : 'text-cyan-300'
                }`}
              >
                {coreState.label}
              </span>
              <span className="text-cyan-700 hidden sm:inline" aria-hidden="true">·</span>
              <span className="hidden sm:inline font-mono tabular-nums text-[11px] text-cyan-300/75">
                GPU {gpuKnown ? `${gpuPercent}%` : telemetry?.gpuBackendLabel || '—'} · RAM{' '}
                {ramPercent}% · {liveBadge} · {clockText}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenGoogleAuth}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
              signedInIdentity
                ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-200 hover:bg-emerald-500/20'
                : 'bg-cyan-500/10 border-cyan-400/35 text-cyan-100 hover:bg-cyan-500/20'
            }`}
          >
            {signedInIdentity ? (
              <UserCheck className="w-3.5 h-3.5 text-emerald-300" />
            ) : (
              <LogIn className="w-3.5 h-3.5 text-cyan-300" />
            )}
            <span>{signedInIdentity ? signedInIdentity : 'Google Sign-In'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleDock}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-cyan-200 border border-cyan-500/25 bg-[#071521]/80 hover:border-cyan-400/50 transition-colors whitespace-nowrap shrink-0"
          >
            <ChevronDown className="w-3.5 h-3.5" />
            Expand Core
          </button>
        </div>
      </section>
    );
  }

  // Expanded Holographic Command Center Stage
  return (
    <section
      aria-label="Holographic AI Core Command Center"
      className="hud-panel p-5 sm:p-6"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        {/* Left Wing: Radial Telemetry Dials & Segmented System Bars */}
        <div className="lg:col-span-4 space-y-4">
          <div className="flex items-center justify-between border-b border-cyan-500/20 pb-2">
            <span className="hud-heading text-xs font-semibold text-cyan-300">
              System Telemetry
            </span>
            <span className="font-mono tabular-nums text-[11px] text-cyan-400/80">
              {telemetry?.hostName ?? 'workstation-atlas'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <RadialArcDial
              label="GPU Load"
              percent={gpuKnown ? gpuPercent : 0}
              detail={
                gpuKnown
                  ? vramKnown
                    ? `${telemetry?.vramUsedGb}/${telemetry?.vramTotalGb} GB`
                    : telemetry?.gpuBackendLabel || 'live'
                  : telemetry?.gpuBackendLabel || 'unknown'
              }
              tone={gpuKnown && gpuPercent > 88 ? 'amber' : 'cyan'}
            />
            <RadialArcDial
              label="Host RAM"
              percent={ramPercent}
              detail={`${telemetry?.ramUsedGb ?? 0}/${telemetry?.ramTotalGb ?? 0} GB`}
              tone={ramPercent > 88 ? 'amber' : 'cyan'}
            />
          </div>

          <div className="space-y-2.5 pt-2 border-t border-cyan-500/15">
            <SegmentedMeterBar
              label="CPU Core"
              valueText={`${cpuPercent}%`}
              percent={cpuPercent}
            />
            <SegmentedMeterBar
              label="VRAM Pool"
              valueText={vramKnown ? `${vramPercent}%` : 'omitted'}
              percent={vramKnown ? vramPercent : 0}
              tone={vramKnown && vramPercent > 85 ? 'amber' : 'cyan'}
            />
          </div>
        </div>

        {/* Center Stage: Reactive Concentric SVG Holographic AI Core */}
        <div className="lg:col-span-4 flex flex-col items-center text-center">
          <div className="hud-heading text-sm font-bold tracking-[0.22em] text-cyan-200">
            {agentName}
          </div>
          <div className="font-mono tabular-nums text-[11px] text-cyan-400/75 mt-0.5">
            LOCAL {clockText} · {avatarCount} AVATARS · {runningMissionCount} AGENTS
          </div>

          <button
            type="button"
            onClick={onOpenCommand}
            aria-label={`Invoke ${agentName} voice and multimodal command`}
            className="group relative my-2 w-48 h-48 flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded-full"
          >
            <svg viewBox="0 0 220 220" className="w-48 h-48" aria-hidden="true">
              {/* Outer calibrated tick-mark dial */}
              <circle
                cx="110"
                cy="110"
                r="102"
                fill="none"
                stroke="rgba(0, 229, 255, 0.2)"
                strokeWidth="1"
                strokeDasharray="2 5"
                className="hud-spin-slow"
              />
              {/* Segmented primary telemetry arc ring */}
              <circle
                cx="110"
                cy="110"
                r="89"
                fill="none"
                stroke={ringStrokePrimary}
                strokeWidth="2.5"
                strokeOpacity="0.82"
                strokeDasharray="48 16 18 14 66 20"
                className="hud-spin-med"
              />
              {/* Counter-rotating inner precision ring */}
              <circle
                cx="110"
                cy="110"
                r="73"
                fill="none"
                stroke={ringStrokeSecondary}
                strokeWidth="4"
                strokeDasharray="24 10 8 10"
                className="hud-spin-reverse"
              />
              {/* Cardinal reticle ticks */}
              <line x1="110" y1="4" x2="110" y2="16" stroke={ringStrokePrimary} strokeWidth="1.5" />
              <line x1="110" y1="204" x2="110" y2="216" stroke={ringStrokePrimary} strokeWidth="1.5" />
              <line x1="4" y1="110" x2="16" y2="110" stroke={ringStrokePrimary} strokeWidth="1.5" />
              <line x1="204" y1="110" x2="216" y2="110" stroke={ringStrokePrimary} strokeWidth="1.5" />
              {/* Inner luminous reactive core aperture */}
              <circle
                cx="110"
                cy="110"
                r="52"
                fill="rgba(0, 212, 255, 0.08)"
                stroke={ringStrokePrimary}
                strokeOpacity="0.65"
                strokeWidth="1.5"
                className="hud-core-pulse"
              />
              <circle
                cx="110"
                cy="110"
                r="38"
                fill="none"
                stroke={ringStrokePrimary}
                strokeOpacity="0.32"
                strokeWidth="1"
                strokeDasharray="4 4"
              />
            </svg>

            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 pointer-events-none">
              <span
                className={`hud-heading text-xs font-bold tracking-[0.14em] ${
                  coreState.state === 'alert' || coreState.state === 'offline'
                    ? 'text-amber-300'
                    : 'text-cyan-100'
                }`}
              >
                {coreState.label}
              </span>
              <span className="font-mono text-[10px] text-cyan-300/80 mt-1">
                {coreState.sublabel}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenCommand}
            className="inline-flex items-center gap-2 px-4 py-1.5 text-xs font-mono text-cyan-100 border border-cyan-400/40 bg-cyan-500/10 hover:bg-cyan-500/20 hover:border-cyan-300/70 transition-colors whitespace-nowrap"
          >
            <Mic className="w-3.5 h-3.5 text-cyan-300" />
            <span>AWAITING COMMAND…</span>
          </button>
        </div>

        {/* Right Wing: Google Auth Identity + Agentic Command Modules */}
        <div className="lg:col-span-4 space-y-3.5">
          <div className="flex items-center justify-between border-b border-cyan-500/20 pb-2">
            <span className="hud-heading text-xs font-semibold text-cyan-300">
              Identity &amp; Command Modules
            </span>
            <button
              type="button"
              onClick={onToggleDock}
              className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-300/80 hover:text-cyan-100 transition-colors whitespace-nowrap"
            >
              <ChevronUp className="w-3.5 h-3.5" />
              Dock Core
            </button>
          </div>

          {/* Direct Google Auth Access Block */}
          <div className="hud-panel-sm p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="hud-heading text-[11px] text-cyan-300/85">Google Auth Bridge</span>
              <span
                className={`font-mono text-[11px] ${
                  signedInIdentity ? 'text-emerald-300' : 'text-cyan-400/80'
                }`}
              >
                {signedInIdentity ? 'AUTHENTICATED' : 'SIGN-IN READY'}
              </span>
            </div>
            <div className="text-xs text-cyan-50/90 truncate">
              {signedInIdentity
                ? `Operator: ${signedInIdentity} · Session ${bridgeState.session?.sessionId ?? 'active'}`
                : `Sign in with Google to chat ${agentName}. No pair token — Office binds automatically.`}
            </div>
            <button
              type="button"
              onClick={onOpenGoogleAuth}
              className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 transition-colors whitespace-nowrap"
            >
              {signedInIdentity ? (
                <UserCheck className="w-3.5 h-3.5" />
              ) : (
                <LogIn className="w-3.5 h-3.5" />
              )}
              <span>{signedInIdentity ? `Chat ${agentName}` : 'Sign in with Google'}</span>
            </button>
          </div>

          {/* Quick Telemetry & Module Actions */}
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <button
              type="button"
              onClick={onJumpToMissions}
              className="hud-panel-sm p-3 text-left hover:border-cyan-400/50 transition-colors space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] font-mono text-cyan-300/80">
                <span>GATES</span>
                <ShieldAlert
                  className={`w-3.5 h-3.5 ${
                    pendingGateCount > 0 ? 'text-amber-400' : 'text-cyan-400'
                  }`}
                />
              </div>
              <div className="font-mono tabular-nums text-base font-semibold text-cyan-50">
                {pendingGateCount} pending
              </div>
            </button>

            <div className="hud-panel-sm p-3 space-y-1">
              <div className="text-[11px] font-mono text-cyan-300/80">BACKLOG</div>
              <div className="font-mono tabular-nums text-base font-semibold text-cyan-50">
                {openTicketCount} open
                {blockedTicketCount > 0 && (
                  <span className="text-rose-400 text-xs font-normal ml-1.5">
                    · {blockedTicketCount} blk
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onJumpToBoard}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-100 border border-cyan-500/25 bg-[#071521]/80 hover:border-cyan-400/60 transition-colors whitespace-nowrap"
            >
              <PenTool className="w-3.5 h-3.5 text-cyan-300" />
              Sketch Board
            </button>
            <button
              type="button"
              onClick={onJumpToSpatial}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-100 border border-cyan-500/25 bg-[#071521]/80 hover:border-cyan-400/60 transition-colors whitespace-nowrap"
            >
              <Box className="w-3.5 h-3.5 text-cyan-300" />
              3D Spatial HUD
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
