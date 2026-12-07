import React, { useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw, ShieldCheck, ShieldX } from 'lucide-react';
import type { AuditLogEntry } from '../types/blackboard';
import type { PairedDeviceKey } from '../utils/enclaveCrypto';
import { AgentBridgePanel, type ActiveBridgeState } from './AgentBridgePanel';

interface SecurityAuditViewProps {
  agentName: string;
  onRenameAgent: (nextName: string) => void;
  deviceKey: PairedDeviceKey | null;
  pairingStatus: 'pairing' | 'paired' | 'error';
  auditLog: AuditLogEntry[];
  bridgeState: ActiveBridgeState;
  onUpdateBridgeState: React.Dispatch<React.SetStateAction<ActiveBridgeState>>;
  onRotateKeypair: () => Promise<void>;
  onVerifyLedger: () => Promise<{
    valid: boolean;
    totalEntries: number;
    latestHash: string;
    reason?: string;
  }>;
}

export const SecurityAuditView: React.FC<SecurityAuditViewProps> = ({
  agentName,
  onRenameAgent,
  deviceKey,
  pairingStatus,
  auditLog,
  bridgeState,
  onUpdateBridgeState,
  onRotateKeypair,
  onVerifyLedger,
}) => {
  const [rotating, setRotating] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<{
    valid: boolean;
    totalEntries: number;
    latestHash: string;
    reason?: string;
  } | null>(null);

  const handleRotate = async () => {
    setRotating(true);
    try {
      await onRotateKeypair();
    } finally {
      setRotating(false);
    }
  };

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await onVerifyLedger();
      setVerificationResult(res);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-6">
      <AgentBridgePanel
        agentName={agentName}
        onRenameAgent={onRenameAgent}
        bridgeState={bridgeState}
        onUpdateBridgeState={onUpdateBridgeState}
      />

      {/* Zero-Trust Hardware Enclave Summary */}
      <section
        aria-label="Zero-Trust Hardware Enclave Pairing"
        className="bg-[#141B29] border border-slate-800/90 rounded-xl p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <KeyRound className="w-3.5 h-3.5 text-blue-400" />
              <span>Zero-Trust Hardware Bridge</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  pairingStatus === 'paired'
                    ? 'text-emerald-400 font-medium'
                    : pairingStatus === 'error'
                      ? 'text-red-400 font-medium'
                      : 'text-amber-400 font-medium'
                }
              >
                {pairingStatus === 'paired'
                  ? 'Enclave Key Paired'
                  : pairingStatus === 'error'
                    ? 'Pairing Failed'
                    : 'Pairing...'}
              </span>
            </div>
            <h1 className="mt-1.5 text-xl font-semibold text-slate-100">
              Cryptographic Device Identity
            </h1>
            <p className="mt-1 text-sm text-slate-400 max-w-2xl leading-relaxed">
              This companion holds a non-extractable ECDSA P-256 private key in the browser Web Crypto enclave. Every permission gate tap is signed locally and verified on the host server before execution.
            </p>
          </div>

          <button
            type="button"
            disabled={rotating}
            onClick={handleRotate}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-100 hover:bg-slate-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
            {rotating ? 'Rotating Key...' : 'Rotate & Re-Pair Key'}
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4 pt-5 border-t border-slate-800/80 text-xs">
          <div>
            <div className="text-slate-400">Device Identifier</div>
            <div className="mt-1 font-mono text-slate-100">{deviceKey?.deviceId ?? 'Initializing…'}</div>
          </div>
          <div>
            <div className="text-slate-400">SHA-256 Public Key Fingerprint</div>
            <div className="mt-1 font-mono tabular-nums text-blue-300 font-medium">
              {deviceKey?.keyFingerprint ?? '—'}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Signature Scheme</div>
            <div className="mt-1 font-mono text-slate-100">
              {deviceKey?.algorithm ?? 'ECDSA-P256-SHA256'} · Non-extractable
            </div>
          </div>
        </div>
      </section>

      {/* Tamper-Proof Hash-Chained Session Audit Ledger */}
      <section
        aria-label="Tamper-Proof Session Audit Log"
        className="bg-[#141B29] border border-slate-800/90 rounded-xl overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Tamper-Proof Session Audit Log
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Append-only SHA-256 hash chain recording device pairings, biometric verifications, and signed approvals.
            </p>
          </div>

          <button
            type="button"
            disabled={verifying}
            onClick={handleVerify}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {verifying ? 'Verifying Chain...' : 'Verify Ledger Integrity'}
          </button>
        </div>

        {verificationResult && (
          <div
            role="status"
            className={`px-6 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs ${
              verificationResult.valid
                ? 'bg-emerald-500/10 text-emerald-300'
                : 'bg-red-500/10 text-red-300'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              {verificationResult.valid ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <ShieldX className="w-4 h-4 shrink-0" />
              )}
              <span>
                {verificationResult.valid
                  ? `Chain integrity verified across all ${verificationResult.totalEntries} records.`
                  : verificationResult.reason || 'Hash chain mismatch detected.'}
              </span>
            </div>
            <span className="font-mono tabular-nums text-[11px] opacity-85">
              Head: {verificationResult.latestHash.slice(0, 18)}…
            </span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400 bg-[#0F1520]">
                <th className="py-3 px-6">Time</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">Summary</th>
                <th className="py-3 px-4">Key Fingerprint</th>
                <th className="py-3 px-4">Biometric</th>
                <th className="py-3 px-6 text-right">Entry Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-xs">
              {[...auditLog].reverse().map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-3 px-6 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="py-3 px-4 font-medium text-slate-200 whitespace-nowrap capitalize">
                    {entry.eventType.replace(/_/g, ' ')}
                  </td>
                  <td className="py-3 px-4 text-slate-300 max-w-md">{entry.summary}</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-blue-300 whitespace-nowrap">
                    {entry.keyFingerprint}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span
                      className={
                        entry.biometricVerified ? 'text-emerald-400' : 'text-slate-400'
                      }
                    >
                      {entry.biometricVerified ? 'Verified' : 'Standard'}
                    </span>
                  </td>
                  <td className="py-3 px-6 font-mono tabular-nums text-slate-400 text-right whitespace-nowrap">
                    {entry.entryHash.slice(0, 12)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
