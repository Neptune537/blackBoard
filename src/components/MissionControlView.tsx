import React, { useState } from 'react';
import {
  Check,
  Cpu,
  Edit3,
  Fingerprint,
  HardDrive,
  RotateCcw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  HostTelemetry,
  PermissionGate,
  QueuedOfflineCommand,
  SubAgentMission,
} from '../types/blackboard';

interface MissionControlViewProps {
  agentName: string;
  gates: PermissionGate[];
  missions: SubAgentMission[];
  telemetry: HostTelemetry | null;
  offlineQueue: QueuedOfflineCommand[];
  isOffline: boolean;
  signingGateId: string | null;
  onToggleOffline: () => void;
  onRequestGateDecision: (
    gate: PermissionGate,
    decision: 'approved' | 'modified' | 'rolled_back',
    payloadText: string,
  ) => void;
  onOpenCommandComposer: () => void;
  onClearDemoMissions?: () => Promise<void>;
}

export const MissionControlView: React.FC<MissionControlViewProps> = ({
  agentName,
  gates,
  missions,
  telemetry,
  offlineQueue,
  isOffline,
  signingGateId,
  onToggleOffline,
  onRequestGateDecision,
  onOpenCommandComposer,
  onClearDemoMissions,
}) => {
  const [gateFilter, setGateFilter] = useState<'all' | 'pending' | 'resolved'>('all');
  const [editingGateId, setEditingGateId] = useState<string | null>(null);
  const [draftPayload, setDraftPayload] = useState<string>('');

  const filteredGates = gates.filter((g) => {
    if (gateFilter === 'pending') return g.status === 'pending';
    if (gateFilter === 'resolved') return g.status !== 'pending';
    return true;
  });

  const riskLabelColor = (risk: PermissionGate['riskLevel']) => {
    if (risk === 'critical') return 'text-red-400';
    if (risk === 'high') return 'text-amber-400';
    if (risk === 'medium') return 'text-blue-400';
    return 'text-slate-400';
  };

  const statusLabelColor = (status: PermissionGate['status']) => {
    if (status === 'approved' || status === 'modified') return 'text-emerald-400';
    if (status === 'rolled_back') return 'text-red-400';
    return 'text-amber-400';
  };

  return (
    <div className="space-y-6">
      {/* Host Telemetry & Mesh Summary Row */}
      <section
        aria-label="Host Workstation Resource Monitor"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div className="hud-panel p-4">
          <div className="flex items-center justify-between text-xs text-cyan-300/75 font-mono">
            <span className="hud-heading">Host GPU Load</span>
            <Cpu className="w-3.5 h-3.5 text-cyan-300" />
          </div>
          <div className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-cyan-50">
            {telemetry ? `${telemetry.gpuPercent}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-cyan-300/70 font-mono tabular-nums">
            VRAM {telemetry ? `${telemetry.vramUsedGb} / ${telemetry.vramTotalGb} GB` : '—'}
          </div>
        </div>

        <div className="hud-panel p-4">
          <div className="flex items-center justify-between text-xs text-cyan-300/75 font-mono">
            <span className="hud-heading">Workstation RAM</span>
            <HardDrive className="w-3.5 h-3.5 text-cyan-300" />
          </div>
          <div className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-cyan-50">
            {telemetry ? `${telemetry.ramUsedGb} GB` : '—'}
          </div>
          <div className="mt-1 text-xs text-cyan-300/70 font-mono tabular-nums">
            of {telemetry ? `${telemetry.ramTotalGb} GB` : '—'} · CPU {telemetry?.cpuPercent ?? 0}%
          </div>
        </div>

        <div className="hud-panel p-4">
          <div className="flex items-center justify-between text-xs text-cyan-300/75 font-mono">
            <span className="hud-heading">Mesh Transport</span>
            {isOffline ? (
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Wifi className="w-3.5 h-3.5 text-cyan-300" />
            )}
          </div>
          <div className="mt-2 text-lg font-display font-bold text-cyan-50">
            {isOffline
              ? 'Offline Queue Mode'
              : telemetry?.telemetrySource === 'agent_push'
                ? 'Live Agent Push'
                : telemetry?.meshProtocol ?? 'Same-Origin WS/SSE'}
          </div>
          <div className="mt-1 text-xs text-cyan-300/70 font-mono tabular-nums">
            {isOffline
              ? '0 open ports · local cache active'
              : `${telemetry?.hostName ?? 'blackboard-host'} · ${
                  telemetry?.telemetrySource === 'agent_push' ? 'real agent telemetry' : 'host OS metrics'
                }`}
          </div>
        </div>

        <div className="hud-panel p-4 flex flex-col justify-between">
          <div className="hud-heading text-xs text-cyan-300/75">Local-First Resilience</div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-cyan-50 font-mono tabular-nums">
              {offlineQueue.filter((c) => c.status === 'queued').length} queued
            </span>
            <button
              type="button"
              onClick={onToggleOffline}
              className={`px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isOffline
                  ? 'bg-emerald-400 text-[#050A0E] hover:bg-emerald-300'
                  : 'border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20'
              }`}
            >
              {isOffline ? 'Reconnect Mesh' : 'Simulate Offline'}
            </button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: One-Tap Permission Gates */}
        <section aria-label="One-Tap Permission Gates" className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="hud-heading text-xl font-bold text-cyan-50">One-Tap Permission Gates</h1>
              <p className="text-xs text-cyan-300/70 mt-0.5">
                Every approval is signed locally with your device ECDSA P-256 key before reaching the host.
              </p>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#04090D] border border-cyan-500/25">
              {(
                [
                  { id: 'all', label: `All (${gates.length})` },
                  {
                    id: 'pending',
                    label: `Pending (${gates.filter((g) => g.status === 'pending').length})`,
                  },
                  {
                    id: 'resolved',
                    label: `Resolved (${gates.filter((g) => g.status !== 'pending').length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setGateFilter(tab.id)}
                  className={`px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    gateFilter === tab.id
                      ? 'bg-cyan-500/20 text-cyan-50 border border-cyan-400/40'
                      : 'text-cyan-300/70 hover:text-cyan-100 border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredGates.length === 0 ? (
            <div className="hud-panel p-8 text-center">
              <p className="text-sm text-cyan-100">No permission gates in this filter.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredGates.map((gate) => {
                const isEditing = editingGateId === gate.id;
                const isSigning = signingGateId === gate.id;
                return (
                  <article
                    key={gate.id}
                    className="hud-panel p-5 space-y-3.5"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <ShieldAlert className={`w-3.5 h-3.5 ${riskLabelColor(gate.riskLevel)}`} />
                          <span className={`font-medium capitalize ${riskLabelColor(gate.riskLevel)}`}>
                            {gate.riskLevel} risk
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{gate.agentName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{gate.hostMachine}</span>
                          {gate.estimatedCost && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-amber-300">{gate.estimatedCost}</span>
                            </>
                          )}
                        </div>
                        <h2 className="mt-1.5 text-base font-semibold text-slate-100">
                          {gate.title}
                        </h2>
                        <p className="mt-1 text-sm text-slate-400 leading-relaxed">
                          {gate.summary}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <div className={`text-xs font-semibold capitalize ${statusLabelColor(gate.status)}`}>
                          {gate.status.replace('_', ' ')}
                        </div>
                        {gate.requiresBiometric && (
                          <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <Fingerprint className="w-3 h-3 text-blue-400" />
                            <span>Biometric</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Inspectable / Editable Command Payload */}
                    {isEditing ? (
                      <div className="space-y-2">
                        <label
                          htmlFor={`edit-payload-${gate.id}`}
                          className="block text-xs text-slate-400"
                        >
                          Modify command payload before cryptographic signing
                        </label>
                        <textarea
                          id={`edit-payload-${gate.id}`}
                          rows={2}
                          value={draftPayload}
                          onChange={(e) => setDraftPayload(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-blue-500/70 font-mono text-xs text-slate-100 focus:outline-none"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingGateId(null)}
                            className="px-3 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isSigning || draftPayload.trim().length < 2}
                            onClick={() => {
                              onRequestGateDecision(gate, 'modified', draftPayload.trim());
                              setEditingGateId(null);
                            }}
                            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50"
                          >
                            Sign Modified Payload
                          </button>
                        </div>
                      </div>
                    ) : (
                      <pre className="p-3 rounded-lg bg-[#0B0F17] border border-slate-800/80 text-xs font-mono text-slate-200 overflow-x-auto">
                        {gate.modifiedPayload || gate.payload}
                      </pre>
                    )}

                    {/* Signature Proof or Action Buttons */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="text-xs text-slate-400 font-mono tabular-nums">
                        {gate.signaturePreview
                          ? `Verified ${gate.signaturePreview}`
                          : 'Awaiting local ECDSA signature'}
                      </div>

                      <div className="flex items-center gap-2">
                        {gate.status === 'pending' && !isEditing && (
                          <>
                              <button
                              type="button"
                              disabled={isSigning || isOffline}
                              onClick={() => onRequestGateDecision(gate, 'approved', gate.payload)}
                              aria-label={`Approve ${gate.title}`}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                              {isSigning ? 'Signing...' : 'Approve'}
                            </button>
                            <button
                              type="button"
                              disabled={isSigning || isOffline}
                              onClick={() => {
                                setEditingGateId(gate.id);
                                setDraftPayload(gate.payload);
                              }}
                              aria-label={`Modify ${gate.title}`}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              Modify
                            </button>
                            <button
                              type="button"
                              disabled={isSigning || isOffline}
                              onClick={() => onRequestGateDecision(gate, 'rolled_back', gate.payload)}
                              aria-label={`Rollback ${gate.title}`}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-red-300 hover:bg-red-500/10 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Rollback
                            </button>
                          </>
                        )}

                        {(gate.status === 'approved' || gate.status === 'modified') && (
                          <button
                            type="button"
                            disabled={isSigning || isOffline}
                            onClick={() =>
                              onRequestGateDecision(
                                gate,
                                'rolled_back',
                                gate.modifiedPayload || gate.payload,
                              )
                            }
                            aria-label={`Rollback ${gate.title}`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-300 border border-red-500/30 hover:bg-red-500/10 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Rollback Action
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 5 Cols: Active Background Sub-Agents & Offline Elevator Queue */}
        <div className="lg:col-span-5 space-y-6">
          <section
            aria-label="Active Sub-Agent Missions"
            className="hud-panel p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="hud-heading text-base font-bold text-cyan-50">Active Sub-Agents</h2>
                <p className="text-xs text-cyan-300/70 mt-0.5">
                  Real agent runs pushed via <span className="font-mono text-cyan-200">/v1/ingest/turn</span> alongside optional seed examples.
                </p>
              </div>
              {onClearDemoMissions && missions.some((m) => m.source !== 'live') && (
                <button
                  type="button"
                  onClick={() => void onClearDemoMissions()}
                  className="px-2.5 py-1 text-[11px] font-mono border border-cyan-500/30 bg-[#04090D] text-cyan-200 hover:bg-cyan-500/15 whitespace-nowrap shrink-0"
                >
                  Clear Demo Seeds
                </button>
              )}
            </div>

            {missions.length === 0 ? (
              <p className="text-xs text-cyan-300/70 py-4 border-t border-cyan-500/15">
                No active missions. Push a real Cursor or cloud agent turn to <span className="font-mono text-cyan-100">POST /v1/ingest/turn</span> to populate live sub-agent state.
              </p>
            ) : (
              <div className="divide-y divide-cyan-500/15">
                {missions.map((mission) => (
                  <div key={mission.id} className="py-3.5 first:pt-0 last:pb-0 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium text-cyan-50 truncate">{mission.name}</span>
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 border shrink-0 ${
                            mission.source === 'live'
                              ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                              : 'border-cyan-500/20 bg-[#04090D] text-cyan-400/65'
                          }`}
                        >
                          {mission.source === 'live'
                            ? `LIVE · ${mission.agentSource || 'ingest'}`
                            : 'DEMO SEED'}
                        </span>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-cyan-300/75 shrink-0">
                        {mission.status === 'completed'
                          ? 'Done'
                          : mission.status === 'awaiting_gate'
                            ? 'Paused · Gate'
                            : `ETA ${mission.etaSeconds}s`}
                      </span>
                    </div>
                    <p className="text-xs text-cyan-200/70">{mission.task}</p>
                    <div className="w-full h-1.5 bg-cyan-950/80 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          mission.status === 'completed'
                            ? 'bg-emerald-400'
                            : mission.status === 'awaiting_gate'
                              ? 'bg-amber-400'
                              : 'bg-cyan-400'
                        }`}
                        style={{ width: `${mission.progress}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-cyan-300/70 font-mono tabular-nums">
                      <span>
                        {mission.hostNode}
                        {mission.ticketKey ? ` · ${mission.ticketKey}` : ''} · GPU {mission.gpuPercent}% · {mission.vramGb} GB VRAM
                      </span>
                      <span>{mission.progress}%</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Local-First Offline Command Queue */}
          <section
            aria-label="Local-First Offline Command Queue"
            className="hud-panel p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="hud-heading text-base font-bold text-cyan-50">Offline Command Queue</h2>
                <p className="text-xs text-cyan-300/70 mt-0.5">
                  Cached locally in IndexedDB; auto-flushes to {agentName} on reconnect.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenCommandComposer}
                className="px-3 py-1.5 text-xs font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
              >
                Dictate Task
              </button>
            </div>

            {offlineQueue.length === 0 ? (
              <p className="text-xs text-slate-400 py-3 border-t border-slate-800/80">
                No queued tasks yet. Toggle "Simulate Offline" and submit a command to {agentName} to test elevator-mode replay.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
                {offlineQueue.map((item) => (
                  <div key={item.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-200 truncate">{item.prompt}</span>
                      <span
                        className={`font-mono capitalize shrink-0 ${
                          item.status === 'executed'
                            ? 'text-emerald-400'
                            : item.status === 'failed'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {item.mode} · {new Date(item.queuedAt).toLocaleTimeString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
