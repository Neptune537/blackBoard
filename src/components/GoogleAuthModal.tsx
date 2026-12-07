import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  createAgentBridgeClient,
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_NAME,
  DEFAULT_BRIDGE_URL,
  formatBridgeUnreachableMessage,
  loadSavedGoogleClientId,
  normalizeBridgeUrl,
  saveGoogleClientId,
  type BridgeHealthInfo,
} from '../utils/agentBridge';
import {
  recordOperatorSessionMeta,
  signInWithFirebaseGoogle,
  signOutFirebase,
  syncOperatorProfile,
} from '../firebase';
import type { ActiveBridgeState } from './AgentBridgePanel';

interface GoogleAuthModalProps {
  open: boolean;
  agentName: string;
  bridgeState: ActiveBridgeState;
  onUpdateBridgeState: React.Dispatch<React.SetStateAction<ActiveBridgeState>>;
  onRenameAgent: (nextName: string) => void;
  onClose: () => void;
  onOpenSecurityTab: () => void;
}

const ENV_GOOGLE_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';

export const GoogleAuthModal: React.FC<GoogleAuthModalProps> = ({
  open,
  agentName,
  bridgeState,
  onUpdateBridgeState,
  onRenameAgent,
  onClose,
  onOpenSecurityTab,
}) => {
  const [urlInput, setUrlInput] = useState(bridgeState.bridgeUrl || DEFAULT_BRIDGE_URL);
  const [manualClientId, setManualClientId] = useState<string>(() => loadSavedGoogleClientId());
  const [clientIdDraft, setClientIdDraft] = useState<string>(() => loadSavedGoogleClientId());
  const [health, setHealth] = useState<BridgeHealthInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [gisReady, setGisReady] = useState(false);

  const gisContainerRef = useRef<HTMLDivElement | null>(null);

  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
  const effectiveClientId =
    health?.googleClientId || ENV_GOOGLE_CLIENT_ID || manualClientId;

  const probeBridge = useCallback(
    async (targetUrl?: string, silent = false) => {
      setChecking(true);
      if (!silent) setError(null);
      try {
        const normalized = normalizeBridgeUrl(targetUrl ?? urlInput);
        setUrlInput(normalized);
        onUpdateBridgeState((prev) => ({ ...prev, bridgeUrl: normalized }));
        const client = createAgentBridgeClient(normalized);
        const info = await client.checkHealth();
        setHealth(info);
        if (info.agentName) {
          onRenameAgent(info.agentName);
        } else if (info.reachable) {
          onRenameAgent(DEFAULT_AGENT_NAME);
        }
        if (info.reachable) {
          setNotice(
            `Office chat ready · chatting with ${info.agentName || DEFAULT_AGENT_NAME}${
              info.userPairTokenRequired === false ? ' · Google sign-in only' : ''
            }.`,
          );
        } else if (!silent) {
          setNotice(null);
          setError(info.error || formatBridgeUnreachableMessage(normalized));
        }
      } catch (err) {
        setHealth({ reachable: false, error: formatBridgeUnreachableMessage(urlInput) });
        if (!silent) {
          setError(err instanceof Error ? err.message : formatBridgeUnreachableMessage(urlInput));
        }
      } finally {
        setChecking(false);
      }
    },
    [urlInput, onUpdateBridgeState, onRenameAgent],
  );

  useEffect(() => {
    if (open) {
      setUrlInput(bridgeState.bridgeUrl || DEFAULT_BRIDGE_URL);
      const saved = loadSavedGoogleClientId();
      setManualClientId(saved);
      setClientIdDraft(saved);
      setError(null);
      void probeBridge(bridgeState.bridgeUrl || DEFAULT_BRIDGE_URL, true);
    }
  }, [open, bridgeState.bridgeUrl, probeBridge]);

  const handleExchangeIdToken = useCallback(
    async (idToken: string) => {
      setExchanging(true);
      setError(null);
      setNotice(null);
      try {
        const client = createAgentBridgeClient(bridgeState.bridgeUrl);
        const auth = await client.exchangeGoogleIdToken(idToken);
        const session = await client.createSession(auth.sessionToken, {
          title: 'Blackboard HUD Session',
          workspace: 'blackboard',
          agentId: DEFAULT_AGENT_ID,
        });
        const messages = await client
          .listMessages(auth.sessionToken, session.sessionId)
          .catch(() => []);
        const discoveredAgent = session.agentName || auth.agentName || DEFAULT_AGENT_NAME;
        onRenameAgent(discoveredAgent);

        onUpdateBridgeState((prev) => ({
          ...prev,
          auth,
          session,
          messages,
        }));
        setHealth((prev) => ({ ...(prev ?? { reachable: true }), reachable: true }));
        setNotice(`Signed in with Google — chatting with ${discoveredAgent}.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Google token exchange failed.');
      } finally {
        setExchanging(false);
      }
    },
    [bridgeState.bridgeUrl, onUpdateBridgeState, onRenameAgent],
  );

  useEffect(() => {
    if (!open || bridgeState.auth || !effectiveClientId || !gisContainerRef.current) {
      setGisReady(false);
      return;
    }

    let cancelled = false;
    let attempts = 0;

    const tryInit = () => {
      if (cancelled || !gisContainerRef.current) return;
      const gsi = window.google?.accounts?.id;
      if (!gsi) {
        if (attempts < 15) {
          attempts += 1;
          window.setTimeout(tryInit, 300);
        }
        return;
      }
      try {
        gisContainerRef.current.innerHTML = '';
        gsi.initialize({
          client_id: effectiveClientId,
          callback: (resp) => {
            if (resp.credential) {
              void handleExchangeIdToken(resp.credential);
            }
          },
          auto_select: false,
        });
        gsi.renderButton(gisContainerRef.current, {
          theme: 'filled_black',
          size: 'large',
          text: 'signin_with',
          shape: 'rectangular',
          width: 280,
        });
        setGisReady(true);
      } catch {
        setGisReady(false);
      }
    };

    tryInit();
    return () => {
      cancelled = true;
    };
  }, [open, bridgeState.auth, effectiveClientId, handleExchangeIdToken]);

  if (!open) return null;

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = clientIdDraft.trim();
    if (cleaned.length < 10) {
      setError('Enter your public Google OAuth Web Client ID (ends with .apps.googleusercontent.com).');
      return;
    }
    const saved = saveGoogleClientId(cleaned);
    setManualClientId(saved);
    setClientIdDraft(saved);
    setError(null);
    setNotice('Public Google OAuth Client ID saved. Click the Google Sign-In button below.');
  };

  const handleClearClientId = () => {
    saveGoogleClientId('');
    setManualClientId('');
    setClientIdDraft('');
    setGisReady(false);
  };

  const handleFirebaseGoogleSignIn = async () => {
    setExchanging(true);
    setError(null);
    setNotice(null);
    try {
      const { user, firebaseIdToken, googleOAuthIdToken } = await signInWithFirebaseGoogle();
      // Sync operator profile in Firestore (non-blocking if rules/network delay)
      const synced = await syncOperatorProfile(user, agentName).catch(() => null);
      if (synced?.preferredAgentName && synced.preferredAgentName !== agentName) {
        onRenameAgent(synced.preferredAgentName);
      }

      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const auth =
        health?.mode === 'external' && googleOAuthIdToken
          ? await client.exchangeGoogleIdToken(googleOAuthIdToken)
          : await client.exchangeFirebaseIdToken(firebaseIdToken);

      const sessionTitle = 'Blackboard HUD Session';
      const session = await client.createSession(auth.sessionToken, {
        title: sessionTitle,
        workspace: 'blackboard',
        agentId: DEFAULT_AGENT_ID,
      });
      const messages = await client
        .listMessages(auth.sessionToken, session.sessionId)
        .catch(() => []);
      const discoveredAgent = session.agentName || auth.agentName || DEFAULT_AGENT_NAME;
      onRenameAgent(discoveredAgent);

      void recordOperatorSessionMeta(
        user,
        session.sessionId,
        sessionTitle,
        bridgeState.bridgeUrl,
      ).catch(() => {
        // Non-blocking session metadata audit
      });

      onUpdateBridgeState((prev) => ({
        ...prev,
        auth,
        session,
        messages,
      }));
      setHealth((prev) => ({ ...(prev ?? { reachable: true }), reachable: true }));
      setNotice(
        `Signed in with Google (${user.email}) — chatting with ${discoveredAgent}. No pair token needed.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setExchanging(false);
    }
  };

  const handleSignOut = () => {
    window.google?.accounts?.id?.disableAutoSelect?.();
    void signOutFirebase().catch(() => {
      // Ignore Firebase sign-out errors if not signed in via Firebase
    });
    onUpdateBridgeState((prev) => ({
      ...prev,
      auth: null,
      session: null,
      messages: [],
    }));
    setNotice('Signed out and cleared in-memory Bearer token.');
    setError(null);
  };

  const handleCopyOrigin = async () => {
    try {
      await navigator.clipboard.writeText(currentOrigin);
      setCopiedOrigin(true);
      window.setTimeout(() => setCopiedOrigin(false), 1800);
    } catch {
      // Ignore clipboard failure in restricted iframes
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#02060A]/80 backdrop-blur-sm"
    >
      <div className="hud-panel w-full max-w-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-cyan-500/20">
          <div>
            <div className="flex items-center gap-2 text-xs font-mono text-cyan-300/80">
              <ShieldCheck className="w-3.5 h-3.5 text-cyan-300" />
              <span>GOOGLE · CHAT {agentName.toUpperCase()}</span>
            </div>
            <h2
              id="google-auth-modal-title"
              className="hud-heading text-lg font-bold text-cyan-50 mt-1"
            >
              Sign in with Google
            </h2>
            <p className="text-xs text-cyan-200/70 mt-0.5">
              The only handshake. After Google succeeds, BlackBoard opens a chat session with{' '}
              {agentName || DEFAULT_AGENT_NAME} automatically — no pair token to paste.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Google Sign-In dialog"
            className="p-2 text-cyan-300/75 hover:text-cyan-50 hover:bg-cyan-500/10 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div
            className={`flex items-center justify-between gap-2 px-3 py-2 text-[11px] font-mono border ${
              health?.reachable
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-400/35 bg-amber-500/10 text-amber-100'
            }`}
          >
            <span>
              {health?.reachable
                ? `Office ready · ${health.agentName || agentName || DEFAULT_AGENT_NAME}`
                : checking
                  ? 'Checking Office…'
                  : 'Start Office / launcher on this machine'}
            </span>
            <button
              type="button"
              onClick={() => void probeBridge(urlInput, false)}
              disabled={checking}
              className="inline-flex items-center gap-1 underline-offset-2 hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
              Retry
            </button>
          </div>

          {/* Happy path: Google only */}
          <div className="space-y-3">
            {bridgeState.auth ? (
              <div className="hud-panel-sm p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Signed-in Google Account</span>
                  <span className="font-medium text-emerald-300">
                    {bridgeState.auth.email || bridgeState.auth.name || 'Verified Operator'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Chatting with</span>
                  <span className="font-medium text-cyan-100">
                    {agentName || bridgeState.session?.agentName || DEFAULT_AGENT_NAME}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Session</span>
                  <span className="font-mono text-cyan-100">
                    {bridgeState.session?.sessionId || 'Active'}
                  </span>
                </div>
                <div className="pt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="hud-panel-sm p-4 space-y-3">
                  <p className="text-xs text-cyan-100/85 leading-relaxed">
                    Tap once. We create (or resume) your Office session as{' '}
                    {agentName || DEFAULT_AGENT_NAME} — you never mint or paste a pair token.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleFirebaseGoogleSignIn()}
                    disabled={exchanging}
                    className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 transition-colors"
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    {exchanging ? 'Signing in…' : 'Sign in with Google'}
                  </button>
                  {health?.reachable === false && (
                    <p className="text-[11px] text-amber-200/90 leading-relaxed">
                      {health.error || formatBridgeUnreachableMessage(urlInput)}
                    </p>
                  )}
                </div>

                {effectiveClientId ? (
                  <details className="hud-panel-sm p-3 text-xs">
                    <summary className="cursor-pointer font-mono text-[11px] text-cyan-300/85 select-none">
                      Alternative: Direct Google GIS button
                    </summary>
                    <div className="mt-3 space-y-2.5">
                      <div ref={gisContainerRef} className="min-h-[44px] flex items-center" />
                      {!gisReady && (
                        <p className="text-xs text-cyan-300/75 font-mono">
                          Loading Google Identity Services button…
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-cyan-400/75">
                        <span className="truncate">Client ID: {effectiveClientId}</span>
                        {manualClientId && !health?.googleClientId && (
                          <button
                            type="button"
                            onClick={handleClearClientId}
                            className="text-cyan-300 hover:text-cyan-100 underline whitespace-nowrap shrink-0"
                          >
                            Change ID
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                ) : null}
              </div>
            )}
          </div>

          {/* Remote / advanced — not the daily local path */}
          <details className="pt-3 border-t border-cyan-500/15 text-xs">
            <summary className="cursor-pointer font-mono text-[11px] text-cyan-300/85 select-none py-1">
              Remote / deep-link fallback (QR, off-LAN, hosted)
            </summary>
            <div className="mt-3 space-y-3">
              <p className="text-[11px] text-cyan-200/75 leading-relaxed">
                Only when you are not on the same machine as Office: open a host QR or{' '}
                <span className="font-mono text-cyan-100">blackboard://pair?bridge=…</span> link.
                Still no pair-token paste.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void probeBridge(urlInput, false);
                }}
                className="space-y-1.5"
              >
                <label htmlFor="modal-bridge-url" className="font-mono text-cyan-300/85 text-[11px]">
                  Bridge URL
                </label>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => void probeBridge(DEFAULT_BRIDGE_URL, false)}
                    className={`px-2.5 py-1 font-mono border transition-colors ${
                      urlInput === DEFAULT_BRIDGE_URL
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                        : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/80 hover:text-cyan-100'
                    }`}
                  >
                    Local Office bridge
                  </button>
                  <button
                    type="button"
                    onClick={() => void probeBridge(currentOrigin, false)}
                    className={`px-2.5 py-1 font-mono border transition-colors ${
                      urlInput === currentOrigin
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                        : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/80 hover:text-cyan-100'
                    }`}
                  >
                    Built-in same-origin
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="modal-bridge-url"
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder={DEFAULT_BRIDGE_URL}
                    className="flex-1 px-3 py-2 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
                  />
                  <button
                    type="submit"
                    disabled={checking}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-cyan-500/15 border border-cyan-400/40 text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                    {checking ? 'Probing…' : 'Use URL'}
                  </button>
                </div>
              </form>

              {!effectiveClientId && (
                <form onSubmit={handleSaveClientId} className="hud-panel-sm p-3.5 space-y-2">
                  <p className="text-[11px] text-cyan-200/75 leading-relaxed">
                    Optional public <span className="font-mono text-cyan-200">GOOGLE_CLIENT_ID</span>{' '}
                    if the bridge does not advertise one.
                  </p>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <label htmlFor="modal-google-client-id" className="sr-only">
                      Public Google OAuth Web Client ID
                    </label>
                    <input
                      id="modal-google-client-id"
                      type="text"
                      value={clientIdDraft}
                      onChange={(e) => setClientIdDraft(e.target.value)}
                      placeholder="1234567890-abc.apps.googleusercontent.com"
                      className="flex-1 px-3 py-1.5 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-medium border border-cyan-400/40 bg-cyan-500/15 text-cyan-100 hover:bg-cyan-500/25 transition-colors whitespace-nowrap shrink-0"
                    >
                      Enable GIS Button
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-1.5 text-[11px] text-cyan-300/75">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono">Authorized JavaScript origin</span>
                  <button
                    type="button"
                    onClick={handleCopyOrigin}
                    className="inline-flex items-center gap-1 px-2 py-0.5 border border-cyan-500/30 text-cyan-200 hover:bg-cyan-500/15 whitespace-nowrap shrink-0"
                  >
                    {copiedOrigin ? (
                      <Check className="w-3 h-3 text-emerald-300" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedOrigin ? 'Copied' : 'Copy Origin'}
                  </button>
                </div>
                <div className="font-mono text-cyan-100 break-all bg-[#04090D] border border-cyan-500/20 px-2.5 py-1.5">
                  {currentOrigin}
                </div>
              </div>
            </div>
          </details>

          {notice && (
            <div
              role="status"
              className="flex items-center gap-2 px-3 py-2 bg-emerald-500/10 border border-emerald-400/35 text-xs text-emerald-200"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-300" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3 py-2 bg-rose-500/10 border border-rose-500/40 text-xs text-rose-200"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-cyan-500/15">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSecurityTab();
              }}
              className="inline-flex items-center gap-1.5 text-xs text-cyan-300 hover:text-cyan-100 transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open Full Bridge Diagnostics
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-medium text-cyan-200 border border-cyan-500/30 hover:bg-cyan-500/10"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
