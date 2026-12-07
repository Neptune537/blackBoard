import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, Mic, MicOff, Pencil, Send, WifiOff, X } from 'lucide-react';
import { formatAskAgentLabel, normalizeAgentName } from '../utils/agentBridge';

interface JarvisCommandModalProps {
  open: boolean;
  agentName: string;
  isOffline: boolean;
  isBusy: boolean;
  initialPrompt?: string;
  attachedSnapshot: string | null;
  bridgeSessionId?: string | null;
  onRenameAgent: (nextName: string) => void;
  onClose: () => void;
  onCaptureCanvas: () => string;
  onSubmitCommand: (payload: {
    prompt: string;
    mode: 'voice' | 'text' | 'sketch';
    imageSnapshot?: string;
    routeToBridge?: boolean;
  }) => Promise<void>;
}

const PRESET_COMMANDS = [
  'Generate CNC 3D housing CAD for the circled RA-4000-X actuator',
  'Write a firmware diff adding over-current trip protection and queue a deploy gate',
  'Analyze GPU and VRAM load across active sub-agents',
];

export const JarvisCommandModal: React.FC<JarvisCommandModalProps> = ({
  open,
  agentName,
  isOffline,
  isBusy,
  initialPrompt = '',
  attachedSnapshot,
  bridgeSessionId,
  onRenameAgent,
  onClose,
  onCaptureCanvas,
  onSubmitCommand,
}) => {
  const displayAgent = normalizeAgentName(agentName);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [includeCanvas, setIncludeCanvas] = useState(true);
  const [routeToBridge, setRouteToBridge] = useState(Boolean(bridgeSessionId));
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(displayAgent);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  useEffect(() => {
    if (open) {
      setPrompt(initialPrompt);
      setRouteToBridge(Boolean(bridgeSessionId));
      setNameDraft(normalizeAgentName(agentName));
      setEditingName(false);
      setError(null);
      setVoiceNotice(null);
    }
  }, [open, initialPrompt, bridgeSessionId, agentName]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  if (!open) return null;

  const handleSaveAgentName = () => {
    onRenameAgent(nameDraft);
    setEditingName(false);
  };

  const toggleVoiceCapture = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) {
      setVoiceNotice('Browser speech recognition is unavailable here—type or pick a preset command below.');
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    try {
      const rec = new SpeechRec() as {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      rec.continuous = false;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript;
        if (transcript) {
          setPrompt((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      rec.onerror = () => {
        setListening(false);
        setVoiceNotice('Microphone capture did not detect audio. You can type your instruction directly.');
      };
      rec.onend = () => setListening(false);
      recognitionRef.current = rec;
      setListening(true);
      setVoiceNotice(null);
      rec.start();
    } catch {
      setListening(false);
      setVoiceNotice('Could not start microphone dictation.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (prompt.trim().length < 2) {
      setError(`Enter or dictate a command for ${displayAgent} first.`);
      return;
    }
    setError(null);
    const snapshot = includeCanvas ? attachedSnapshot || onCaptureCanvas() : undefined;
    await onSubmitCommand({
      prompt: prompt.trim(),
      mode: listening ? 'voice' : includeCanvas ? 'sketch' : 'text',
      imageSnapshot: snapshot || undefined,
      routeToBridge: Boolean(bridgeSessionId && routeToBridge),
    });
    setPrompt('');
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
    >
      <div className="w-full max-w-xl bg-[#141B29] border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-800">
          <div className="min-w-0 flex-1">
            {editingName ? (
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="agent-name-inline-input" className="sr-only">
                  Your agent name
                </label>
                <input
                  id="agent-name-inline-input"
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveAgentName();
                    } else if (e.key === 'Escape') {
                      setEditingName(false);
                      setNameDraft(displayAgent);
                    }
                  }}
                  placeholder="Enter your agent's name"
                  maxLength={32}
                  autoFocus
                  className="px-2.5 py-1 rounded-md bg-[#0B0F17] border border-blue-500 text-sm text-slate-100 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveAgentName}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-500"
                >
                  <Check className="w-3.5 h-3.5" />
                  Save Name
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingName(false);
                    setNameDraft(displayAgent);
                  }}
                  className="px-2 py-1 rounded-md text-xs text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <h2 id="agent-modal-title" className="text-base font-semibold text-slate-100 truncate">
                  {formatAskAgentLabel(displayAgent)}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(displayAgent);
                    setEditingName(true);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors shrink-0"
                >
                  <Pencil className="w-3 h-3" />
                  Rename
                </button>
              </div>
            )}
            <p className="text-xs text-slate-400 mt-0.5">
              Voice dictation, annotated sketch analysis, or workstation task dispatch.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${formatAskAgentLabel(displayAgent)} dialog`}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {isOffline && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
              <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <div>
                Mesh signal offline (Elevator Mode). Submitting will persist this command to your local IndexedDB queue and execute it automatically on reconnect.
              </div>
            </div>
          )}

          <div>
            <label htmlFor="agent-command-input" className="block text-xs text-slate-400 mb-1.5">
              Instruction or voice transcript
            </label>
            <textarea
              id="agent-command-input"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`e.g., Ask ${displayAgent} to inspect the circled actuator gear and generate a 3D CNC housing preview...`}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={toggleVoiceCapture}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  listening
                    ? 'bg-red-600 text-white'
                    : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
              >
                {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {listening ? 'Stop Dictation' : 'Voice Dictate'}
              </button>

              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeCanvas}
                  onChange={(e) => setIncludeCanvas(e.target.checked)}
                  className="accent-blue-500 rounded"
                />
                <Camera className="w-3.5 h-3.5 text-slate-400" />
                Attach Blackboard frame
              </label>

              {bridgeSessionId && (
                <label className="inline-flex items-center gap-2 text-xs text-emerald-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={routeToBridge}
                    onChange={(e) => setRouteToBridge(e.target.checked)}
                    className="accent-emerald-500 rounded"
                  />
                  Route to Office Live ({bridgeSessionId.slice(0, 12)})
                </label>
              )}
            </div>
          </div>

          {voiceNotice && <p className="text-xs text-amber-300">{voiceNotice}</p>}
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="space-y-1.5 pt-1">
            <div className="text-xs text-slate-400">Quick commands</div>
            <div className="flex flex-col gap-1.5">
              {PRESET_COMMANDS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setPrompt(preset)}
                  className="text-left px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-800 hover:border-slate-600 text-xs text-slate-300 hover:text-white transition-colors"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              {isOffline
                ? 'Queue Locally'
                : isBusy
                  ? 'Dispatching...'
                  : `Send to ${displayAgent}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
