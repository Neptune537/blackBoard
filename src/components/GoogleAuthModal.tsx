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
  DEFAULT_BRIDGE_URL,
  loadSavedGoogleClientId,
  normalizeBridgeUrl,
  saveGoogleClientId,
  type BridgeHealthInfo,
} from '../utils/agentBridge';
import {
  FIREBASE_PROJECT_ID,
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
        }
        if (info.reachable) {
          setNotice(
            `Bridge reachable at ${normalized}${info.googleClientId ? ' · Google Client ID auto-detected.' : '.'}`,
          );
        } else if (!silent) {
          setNotice(null);
        }
      } catch (err) {
        setHealth({ reachable: false });
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Invalid bridge URL.');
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
        });
        const messages = await client
          .listMessages(auth.sessionToken, session.sessionId)
          .catch(() => []);
        const discoveredAgent = session.agentName || auth.agentName;
        if (discoveredAgent) onRenameAgent(discoveredAgent);

        onUpdateBridgeState((prev) => ({
          ...prev,
          auth,
          session,
          messages,
        }));
        setHealth((prev) => ({ ...(prev ?? { reachable: true }), reachable: true }));
        setNotice(`Authenticated with Google and opened session ${session.sessionId}.`);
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
      });
      const messages = await client
        .listMessages(auth.sessionToken, session.sessionId)
        .catch(() => []);
      const discoveredAgent = session.agentName || auth.agentName;
      if (discoveredAgent) onRenameAgent(discoveredAgent);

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
      setNotice(`Signed in with Google (${user.email}) and opened live session ${session.sessionId}.`);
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
              <span>GOOGLE IDENTITY SERVICES · BRIDGE AUTH</span>
            </div>
            <h2
              id="google-auth-modal-title"
              className="hud-heading text-lg font-bold text-cyan-50 mt-1"
            >
              Sign in with Google Auth
            </h2>
            <p className="text-xs text-cyan-200/70 mt-0.5">
              Authenticate via Google GIS to exchange an <span className="font-mono text-cyan-100">id_token</span> with your local <span className="font-mono text-cyan-100">studio_website_agent_bridge</span> and connect to {agentName}.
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
          {/* Step 1: Bridge Endpoint Check */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void probeBridge(urlInput, false);
            }}
            className="space-y-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label htmlFor="modal-bridge-url" className="font-mono text-cyan-300/85">
                1. Bridge Endpoint (<span className="text-cyan-100">VITE_BRIDGE_URL</span>)
              </label>
              <span
                className={`font-mono text-[11px] ${
                  health?.reachable ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {health?.reachable
                  ? health.mode === 'builtin'
                    ? 'BUILT-IN /v1 BRIDGE READY'
                    : 'EXTERNAL BRIDGE REACHABLE'
                  : 'NOT REACHABLE YET'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => void probeBridge(currentOrigin, false)}
                className={`px-2.5 py-1 font-mono border transition-colors ${
                  urlInput === currentOrigin
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                    : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/80 hover:text-cyan-100'
                }`}
              >
                Built-in Same-Origin (/v1)
              </button>
              <button
                type="button"
                onClick={() => void probeBridge(DEFAULT_BRIDGE_URL, false)}
                className={`px-2.5 py-1 font-mono border transition-colors ${
                  urlInput === DEFAULT_BRIDGE_URL
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                    : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/80 hover:text-cyan-100'
                }`}
              >
                External Rust (:8787)
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="modal-bridge-url"
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="http://127.0.0.1:8787"
                className="flex-1 px-3 py-2 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
              />
              <button
                type="submit"
                disabled={checking}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-cyan-500/15 border border-cyan-400/40 text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                {checking ? 'Probing…' : 'Probe Bridge'}
              </button>
            </div>
          </form>

          {/* Step 2: One-Click Google Sign-In (Firebase Auth) + Optional GIS Client ID */}
          <div className="pt-3 border-t border-cyan-500/15 space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs font-mono text-cyan-300/85">
              <span>2. Standard Google Sign-In</span>
              <span className="text-[10px] text-emerald-300">
                FIREBASE AUTH · {FIREBASE_PROJECT_ID}
              </span>
            </div>

            {bridgeState.auth ? (
              <div className="hud-panel-sm p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Signed-in Google Account</span>
                  <span className="font-medium text-emerald-300">
                    {bridgeState.auth.email || bridgeState.auth.name || 'Verified Operator'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Active Bridge Session</span>
                  <span className="font-mono text-cyan-100">
                    {bridgeState.session?.sessionId || 'Active'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300/80">Token Security</span>
                  <span className="font-mono text-emerald-300">In-memory Bearer only</span>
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
                {/* Primary One-Click Firebase Google Sign-In */}
                <div className="hud-panel-sm p-4 space-y-3">
                  <p className="text-xs text-cyan-100/85 leading-relaxed">
                    Sign in with your Google account in one click. Your verified identity automatically opens an authenticated, live-ticking bridge session and syncs your agent preferences.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleFirebaseGoogleSignIn()}
                    disabled={exchanging}
                    className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 transition-colors"
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    {exchanging ? 'Authenticating with Google…' : 'Continue with Google'}
                  </button>
                </div>

                {/* Optional Direct GIS Client ID (for external Rust studio_website_agent_bridge) */}
                {effectiveClientId ? (
                  <details className="hud-panel-sm p-3 text-xs">
                    <summary className="cursor-pointer font-mono text-[11px] text-cyan-300/85 select-none">
                      Alternative: Direct Google GIS Button (for External Rust Bridge :8787)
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
                ) : (
                  <form onSubmit={handleSaveClientId} className="hud-panel-sm p-3.5 space-y-2">
                    <p className="text-[11px] text-cyan-200/75 leading-relaxed">
                      Optional for external Rust bridge (<span className="font-mono">:8787</span>): paste a custom public <span className="font-mono text-cyan-200">GOOGLE_CLIENT_ID</span>.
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
              </div>
            )}
          </div>

          {/* Authorized Origin Helper */}
          <div className="pt-3 border-t border-cyan-500/15 space-y-1.5 text-[11px] text-cyan-300/75">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono">Authorized JavaScript Origin (add in Google Cloud &amp; BRIDGE_CORS_ORIGIN):</span>
              <button
                type="button"
                onClick={handleCopyOrigin}
                className="inline-flex items-center gap-1 px-2 py-0.5 border border-cyan-500/30 text-cyan-200 hover:bg-cyan-500/15 whitespace-nowrap shrink-0"
              >
                {copiedOrigin ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                {copiedOrigin ? 'Copied' : 'Copy Origin'}
              </button>
            </div>
            <div className="font-mono text-cyan-100 break-all bg-[#04090D] border border-cyan-500/20 px-2.5 py-1.5">
              {currentOrigin}
            </div>
          </div>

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
