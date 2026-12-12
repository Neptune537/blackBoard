import React, { useState } from 'react';
import { Fingerprint, ShieldCheck, X } from 'lucide-react';
import type { PermissionGate } from '../types/blackboard';

interface BiometricStepUpModalProps {
  gate: PermissionGate | null;
  decision: 'approved' | 'modified';
  payloadText: string;
  keyFingerprint: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export const BiometricStepUpModal: React.FC<BiometricStepUpModalProps> = ({
  gate,
  decision,
  payloadText,
  keyFingerprint,
  onCancel,
  onConfirm,
}) => {
  const [verifying, setVerifying] = useState(false);

  if (!gate) return null;

  const handleVerify = async () => {
    setVerifying(true);
    try {
      await onConfirm();
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="biometric-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75"
    >
      <div className="w-full max-w-md bg-[#141B29] border border-slate-700/90 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Fingerprint className="w-5 h-5 text-blue-400" />
            <h2 id="biometric-modal-title" className="text-base font-semibold text-slate-100">
              Operator Confirm Required
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel operator confirmation"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">
            Confirm as operator to locally sign this{' '}
            <span className="font-semibold text-slate-100">{gate.riskLevel}-risk</span> action
            with your paired device enclave key. Soft product gate — signed, not executed on the host.
          </p>

          <div className="rounded-lg bg-[#0B0F17] border border-slate-800 p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between text-slate-400">
              <span>Action</span>
              <span className="text-slate-200 font-medium capitalize">{decision}</span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Target Host</span>
              <span className="font-mono text-slate-200">{gate.hostMachine}</span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Enclave Key</span>
              <span className="font-mono tabular-nums text-blue-300">{keyFingerprint}</span>
            </div>
            <div className="pt-2 border-t border-slate-800">
              <div className="text-slate-400 mb-1">Signed Payload</div>
              <code className="block font-mono text-[11px] text-slate-200 break-all">
                {payloadText}
              </code>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={verifying}
              className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleVerify}
              disabled={verifying}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              <ShieldCheck className="w-4 h-4" />
              {verifying ? 'Signing Payload...' : 'Confirm & Sign'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
