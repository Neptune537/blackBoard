import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Link2,
  LogOut,
  PlusCircle,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  BRIDGE_INBOX_POLL_MS,
  createAgentBridgeClient,
  DEFAULT_BRIDGE_URL,
  formatAskAgentLabel,
  loadSavedGoogleClientId,
  normalizeAgentName,
  normalizeBridgeUrl,
  saveGoogleClientId,
  type BridgeAuthResult,
  type BridgeHealthInfo,
  type BridgeMessage,
  type BridgeSessionInfo,
} from '../utils/agentBridge';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill';
              width?: number;
            },
          ) => void;
          disableAutoSelect?: () => void;
        };
      };
    };
  }
}

export interface ActiveBridgeState {
  bridgeUrl: string;
  auth: BridgeAuthResult | null;
  session: BridgeSessionInfo | null;
  messages: BridgeMessage[];
}

interface AgentBridgePanelProps {
  agentName: string;
  onRenameAgent: (nextName: string) => void;
  bridgeState: ActiveBridgeState;
  onUpdateBridgeState: React.Dispatch<React.SetStateAction<ActiveBridgeState>>;
}

const ENV_GOOGLE_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';

export const AgentBridgePanel: React.FC<AgentBridgePanelProps> = ({
  agentName,
  onRenameAgent,
  bridgeState,
  onUpdateBridgeState,
}) => {
  const displayAgent = normalizeAgentName(agentName);
  const [agentNameInput, setAgentNameInput] = useState(displayAgent);
  const [urlInput, setUrlInput] = useState(bridgeState.bridgeUrl || DEFAULT_BRIDGE_URL);
  const [manualClientId, setManualClientId] = useState<string>(() => loadSavedGoogleClientId());
  const [clientIdDraft, setClientIdDraft] = useState<string>(() => loadSavedGoogleClientId());
  const [health, setHealth] = useState<BridgeHealthInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [roundTripVerified, setRoundTripVerified] = useState(false);

  const gisContainerRef = useRef<HTMLDivElement | null>(null);
  const [gisReady, setGisReady] = useState(false);
  const autoProbedRef = useRef(false);
  const [inboxLive, setInboxLive] = useState(false);
  const pollInFlightRef = useRef(false);

  useEffect(() => {
    setAgentNameInput(displayAgent);
  }, [displayAgent]);

  const effectiveClientId =
    health?.googleClientId || ENV_GOOGLE_CLIENT_ID || manualClientId;
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';

  const handleExchangeIdToken = useCallback(
    async (idToken: string) => {
      setBusyAction('auth');
      setError(null);
      setNotice(null);
      try {
        const client = createAgentBridgeClient(bridgeState.bridgeUrl);
        const auth = await client.exchangeGoogleIdToken(idToken);
        const session = await client.createSession(auth.sessionToken, {
          title: 'Blackboard Studio Session',
          workspace: 'blackboard',
        });
        const messages = await client
          .listMessages(auth.sessionToken, session.sessionId)
          .catch(() => []);

        const discoveredAgent = session.agentName || auth.agentName;
        if (discoveredAgent) {
          onRenameAgent(discoveredAgent);
        }

        onUpdateBridgeState((prev) => ({
          ...prev,
          auth,
          session,
          messages,
        }));
        setHealth((prev) => ({ ...(prev ?? { reachable: true }), reachable: true }));
        setNotice(
          `Signed in via Google GIS and opened Office Live bridge session ${session.sessionId}.`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Google token exchange failed.');
      } finally {
        setBusyAction(null);
      }
    },
    [bridgeState.bridgeUrl, onUpdateBridgeState, onRenameAgent],
  );

  // Probe bridge reachability and optional public google_client_id / agent_name discovery
  const handleCheckBridge = useCallback(
    async (targetUrl?: string, silentOnUnreachable = false) => {
      setChecking(true);
      if (!silentOnUnreachable) setError(null);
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
        if (!info.reachable) {
          if (!silentOnUnreachable) setNotice(null);
        } else {
          setNotice(
            `Bridge reachable at ${normalized}${info.probedEndpoint ? ` (${info.probedEndpoint})` : ''}. Ready for GIS sign-in.`,
          );
        }
      } catch (err) {
        setHealth({ reachable: false });
        if (!silentOnUnreachable) {
          setError(err instanceof Error ? err.message : 'Invalid bridge URL.');
        }
      } finally {
        setChecking(false);
      }
    },
    [urlInput, onUpdateBridgeState, onRenameAgent],
  );

  // Auto-probe once on mount so a running local bridge is detected immediately
  useEffect(() => {
    if (autoProbedRef.current) return;
    autoProbedRef.current = true;
    void handleCheckBridge(bridgeState.bridgeUrl, true);
  }, [bridgeState.bridgeUrl, handleCheckBridge]);

  // Auto-tick inbox: poll listMessages ~1.5s while a bridge session is active (no SSE on bridge).
  useEffect(() => {
    const sessionToken = bridgeState.auth?.sessionToken;
    const sessionId = bridgeState.session?.sessionId;
    const bridgeUrl = bridgeState.bridgeUrl;
    if (!sessionToken || !sessionId) {
      setInboxLive(false);
      return;
    }

    let cancelled = false;
    setInboxLive(true);

    const pollOnce = async () => {
      if (cancelled || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const client = createAgentBridgeClient(bridgeUrl);
        const messages = await client.listMessages(sessionToken, sessionId);
        if (cancelled) return;
        onUpdateBridgeState((prev) => {
          // Drop updates if the session changed mid-poll
          if (prev.session?.sessionId !== sessionId || prev.auth?.sessionToken !== sessionToken) {
            return prev;
          }
          const prevIds = prev.messages.map((m) => m.id).join('|');
          const nextIds = messages.map((m) => m.id).join('|');
          if (prevIds === nextIds && prev.messages.length === messages.length) {
            return prev;
          }
          return { ...prev, messages };
        });
      } catch {
        // Soft-fail: keep polling; manual Refresh still available for hard errors
      } finally {
        pollInFlightRef.current = false;
      }
    };

    void pollOnce();
    const timer = window.setInterval(() => {
      void pollOnce();
    }, BRIDGE_INBOX_POLL_MS);

    return () => {
      cancelled = true;
      setInboxLive(false);
      window.clearInterval(timer);
    };
  }, [
    bridgeState.auth?.sessionToken,
    bridgeState.session?.sessionId,
    bridgeState.bridgeUrl,
    onUpdateBridgeState,
  ]);

  // Render official Google Identity Services button whenever client_id & GIS script are ready
  useEffect(() => {
    if (bridgeState.auth || !effectiveClientId || !gisContainerRef.current) {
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
          size: 'medium',
          text: 'signin_with',
          shape: 'rectangular',
          width: 240,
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
  }, [bridgeState.auth, effectiveClientId, handleExchangeIdToken]);

  const handleSaveAgentName = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeAgentName(agentNameInput);
    onRenameAgent(cleaned);
    setAgentNameInput(cleaned);
    setNotice(`Agent display name updated to "${cleaned}".`);
  };

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = saveGoogleClientId(clientIdDraft);
    setManualClientId(saved);
    setClientIdDraft(saved);
    if (saved) {
      setNotice('Saved public Google OAuth Web Client ID. Sign in with Google below.');
      setError(null);
    }
  };

  const handleCreateNewSession = async () => {
    if (!bridgeState.auth) return;
    setBusyAction('session');
    setError(null);
    try {
      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const session = await client.createSession(bridgeState.auth.sessionToken, {
        title: `Blackboard Session ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        workspace: 'blackboard',
      });
      if (session.agentName) {
        onRenameAgent(session.agentName);
      }
      onUpdateBridgeState((prev) => ({
        ...prev,
        session,
        messages: [],
      }));
      setRoundTripVerified(false);
      setNotice(`Opened new bridge session ${session.sessionId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create bridge session.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshMessages = async () => {
    if (!bridgeState.auth || !bridgeState.session) return;
    setBusyAction('refresh');
    setError(null);
    try {
      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const messages = await client.listMessages(
        bridgeState.auth.sessionToken,
        bridgeState.session.sessionId,
      );
      onUpdateBridgeState((prev) => ({ ...prev, messages }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch session messages.');
    } finally {
      setBusyAction(null);
    }
  };

  const dispatchBridgeMessage = async (outgoing: string) => {
    if (!bridgeState.auth || !bridgeState.session) return;
    setBusyAction('send');
    setError(null);
    try {
      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const returned = await client.sendMessage(
        bridgeState.auth.sessionToken,
        bridgeState.session.sessionId,
        outgoing,
      );
      setRoundTripVerified(true);
      onUpdateBridgeState((prev) => {
        const localUserMsg: BridgeMessage = {
          id: `local-${Date.now()}`,
          role: 'user',
          content: outgoing,
          createdAt: Date.now(),
        };
        const merged = returned.length > 0 ? returned : [...prev.messages, localUserMsg];
        return { ...prev, messages: merged };
      });
      setNotice(
        `Delivered message to session ${bridgeState.session.sessionId}${returned.length > 0 ? ` (${returned.length} message${returned.length === 1 ? '' : 's'} returned)` : ''}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send bridge message.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeState.auth || !bridgeState.session) return;
    if (messageInput.trim().length < 1) {
      setError('Enter a message to send to the Office Live agent inbox.');
      return;
    }
    const outgoing = messageInput.trim();
    setMessageInput('');
    await dispatchBridgeMessage(outgoing);
  };

  const handleSignOut = () => {
    window.google?.accounts?.id?.disableAutoSelect?.();
    onUpdateBridgeState((prev) => ({
      ...prev,
      auth: null,
      session: null,
      messages: [],
    }));
    setRoundTripVerified(false);
    setNotice('Cleared in-memory bridge session token.');
    setError(null);
  };

  const bridgeStatusText = bridgeState.session
    ? `Session Active · ${bridgeState.session.sessionId}`
    : bridgeState.auth
      ? 'Authenticated · No Session'
      : health?.reachable
        ? 'Bridge Reachable'
        : 'Not Connected';

  const e2eSteps = [
    {
      id: 'health',
      label: 'Bridge reachable',
      detail: health?.reachable
        ? `${bridgeState.bridgeUrl}${health.probedEndpoint ? health.probedEndpoint : ''}`
        : `Probe ${bridgeState.bridgeUrl}`,
      done: Boolean(health?.reachable || bridgeState.auth),
    },
    {
      id: 'auth',
      label: 'GIS token exchanged',
      detail: bridgeState.auth
        ? `POST /v1/auth/google · ${bridgeState.auth.email || 'Bearer token active'}`
        : 'POST /v1/auth/google { id_token }',
      done: Boolean(bridgeState.auth),
    },
    {
      id: 'session',
      label: 'Bridge session created',
      detail: bridgeState.session
        ? `POST /v1/sessions · ${bridgeState.session.sessionId}`
        : 'POST /v1/sessions (Authorization: Bearer)',
      done: Boolean(bridgeState.session),
    },
    {
      id: 'message',
      label: 'Office Live message round-trip',
      detail: roundTripVerified || bridgeState.messages.length > 0
        ? `${bridgeState.messages.length} synced message${bridgeState.messages.length === 1 ? '' : 's'}`
        : 'POST /v1/sessions/:id/messages',
      done: roundTripVerified || bridgeState.messages.length > 0,
    },
  ];

  return (
    <section
      aria-label="Office Live Agent Bridge"
      className="bg-[#141B29] border border-slate-800/90 rounded-xl p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Link2 className="w-3.5 h-3.5 text-blue-400" />
            <span>Office Live Agent Bridge</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                bridgeState.session
                  ? 'text-emerald-400 font-medium'
                  : health?.reachable
                    ? 'text-blue-300 font-medium'
                    : 'text-slate-400 font-medium'
              }
            >
              {bridgeStatusText}
            </span>
          </div>
          <h2 className="mt-1.5 text-lg font-semibold text-slate-100">
            studio_website_agent_bridge Connection
          </h2>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl leading-relaxed">
            Name your personal agent and connect Blackboard to your local Rust bridge using Google Identity Services (GIS). The frontend only needs <span className="font-mono text-slate-200">VITE_BRIDGE_URL</span>—no client secrets or pair tokens are ever stored in the browser, and the Bearer <span className="font-mono text-slate-200">session_token</span> stays strictly in memory.
          </p>
        </div>

        {bridgeState.auth && (
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Disconnect Bridge
          </button>
        )}
      </div>

      {/* Agent Name + Bridge Endpoint Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-4 border-t border-slate-800/80">
        <form
          onSubmit={handleSaveAgentName}
          className="lg:col-span-5 flex items-end gap-2"
        >
          <div className="flex-1">
            <label htmlFor="agent-name-settings-input" className="block text-xs text-slate-400 mb-1.5">
              Your Agent&apos;s Name (shown in &ldquo;{formatAskAgentLabel(displayAgent)}&rdquo;)
            </label>
            <input
              id="agent-name-settings-input"
              type="text"
              value={agentNameInput}
              onChange={(e) => setAgentNameInput(e.target.value)}
              placeholder="e.g., Kuroshio"
              maxLength={32}
              className="w-full px-3.5 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            Save Name
          </button>
        </form>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCheckBridge(urlInput, false);
          }}
          className="lg:col-span-7 flex flex-col sm:flex-row items-stretch sm:items-end gap-2"
        >
          <div className="flex-1">
            <label htmlFor="bridge-url-input" className="block text-xs text-slate-400 mb-1.5">
              Bridge URL (<span className="font-mono">VITE_BRIDGE_URL</span>)
            </label>
            <input
              id="bridge-url-input"
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:8787"
              className="w-full px-3.5 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <button
            type="submit"
            disabled={checking}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking Bridge...' : 'Check Bridge'}
          </button>
        </form>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-3.5 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {health && !health.reachable && health.error && !error && (
        <div className="px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 space-y-1">
          <div>{health.error}</div>
          <div className="text-amber-300/80">
            Verify <span className="font-mono">BRIDGE_CORS_ORIGIN=&apos;{currentOrigin}&apos;</span> is allowed by your running bridge.
          </div>
        </div>
      )}

      {/* GIS Sign-In & Active Session Channel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-slate-800/80">
        {/* Left 6 Cols: Auth & Session State */}
        <div className="lg:col-span-6 space-y-4">
          <div className="text-xs font-medium text-slate-300">
            Authentication &amp; Session Flow
          </div>

          {!bridgeState.auth ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-400 leading-relaxed">
                Sign in with Google Identity Services to exchange your <span className="font-mono text-slate-200">id_token</span> at <span className="font-mono text-slate-200">POST /v1/auth/google</span> and start a Bearer-authenticated Office Live session.
              </p>

              {effectiveClientId ? (
                <div className="space-y-2.5">
                  <div ref={gisContainerRef} className="min-h-[40px]" />
                  {!gisReady && (
                    <p className="text-[11px] text-slate-400">
                      Loading Google Identity Services button…
                    </p>
                  )}
                  <div className="text-[11px] text-slate-500 font-mono truncate">
                    Client ID: {effectiveClientId}
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleSaveClientId}
                  className="rounded-lg bg-[#0B0F17] border border-slate-800 p-3.5 text-xs text-slate-400 space-y-2.5"
                >
                  <div className="text-slate-200 font-medium">
                    Public Google OAuth Web Client ID
                  </div>
                  <p className="leading-relaxed">
                    Click <span className="text-slate-200">Check Bridge</span> if your bridge serves <span className="font-mono text-slate-300">google_client_id</span>, or paste your public Web Client ID below (not a secret) to render the GIS sign-in button immediately.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <label htmlFor="google-client-id-input" className="sr-only">
                      Google OAuth Web Client ID
                    </label>
                    <input
                      id="google-client-id-input"
                      type="text"
                      value={clientIdDraft}
                      onChange={(e) => setClientIdDraft(e.target.value)}
                      placeholder="1234567890-abc.apps.googleusercontent.com"
                      className="flex-1 px-3 py-1.5 rounded-md bg-[#141B29] border border-slate-700 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 whitespace-nowrap shrink-0"
                    >
                      Enable GIS Sign-In
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg bg-[#0B0F17] border border-slate-800 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-slate-400">
                  <span>Signed-in Operator</span>
                  <span className="text-slate-100 font-medium">
                    {bridgeState.auth.email || bridgeState.auth.name || 'Google Account'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-400">
                  <span>Bearer Token Storage</span>
                  <span className="text-emerald-400 font-mono">In-memory only</span>
                </div>
                <div className="flex items-center justify-between text-slate-400">
                  <span>Active Session</span>
                  <span className="font-mono text-blue-300">
                    {bridgeState.session?.sessionId || 'None'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction === 'session'}
                  onClick={handleCreateNewSession}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  New Session
                </button>
                {bridgeState.session && (
                  <>
                    {inboxLive && (
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-emerald-500/10 border border-emerald-500/30 text-emerald-300"
                        title={`Polling listMessages every ${BRIDGE_INBOX_POLL_MS}ms`}
                      >
                        <span className="relative flex h-1.5 w-1.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
                          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
                        </span>
                        Live inbox
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={busyAction === 'refresh'}
                      onClick={handleRefreshMessages}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Refresh Inbox
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === 'send'}
                      onClick={() =>
                        void dispatchBridgeMessage(
                          `Blackboard end-to-end ping for ${displayAgent}`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-600/20 border border-emerald-500/40 text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send Test Ping
                    </button>
                  </>
                )}
              </div>

              {bridgeState.session && (
                <div className="space-y-2.5 pt-2">
                  <div className="max-h-44 overflow-y-auto space-y-2 rounded-lg bg-[#0B0F17] border border-slate-800 p-3">
                    {bridgeState.messages.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Session open. Inbox auto-polls every {BRIDGE_INBOX_POLL_MS / 1000}s. Send a message below, click Send Test Ping, or dispatch from {formatAskAgentLabel(displayAgent)} to talk to Office Live (:8899).
                      </p>
                    ) : (
                      bridgeState.messages.map((msg) => (
                        <div key={msg.id} className="text-xs space-y-0.5">
                          <div className="font-mono text-[10px] text-slate-500">
                            {msg.role} · {new Date(msg.createdAt).toLocaleTimeString()}
                          </div>
                          <p className="text-slate-200 leading-relaxed whitespace-pre-wrap">
                            {msg.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>

                  <form onSubmit={handleSendMessage} className="flex items-center gap-2">
                    <label htmlFor="bridge-message-input" className="sr-only">
                      Message Office Live bridge session
                    </label>
                    <input
                      id="bridge-message-input"
                      type="text"
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      placeholder={`Send message to ${displayAgent} via Office Live…`}
                      className="flex-1 px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'send'}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 6 Cols: Live End-to-End Verification Status + Setup Contract */}
        <div className="lg:col-span-6 space-y-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <Terminal className="w-3.5 h-3.5 text-slate-400" />
              <span>Live End-to-End Bridge Verification</span>
            </div>

            <div className="rounded-lg bg-[#0B0F17] border border-slate-800 divide-y divide-slate-800/80">
              {e2eSteps.map((step, idx) => (
                <div key={step.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5 min-w-0">
                    {step.done ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className={step.done ? 'text-slate-100 font-medium' : 'text-slate-300'}>
                        {idx + 1}. {step.label}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate">
                        {step.detail}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-[10px] shrink-0 mt-0.5 ${
                      step.done ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {step.done ? 'VERIFIED' : 'PENDING'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="text-[11px] text-slate-400 leading-relaxed space-y-1">
            <div>
              Allowed OAuth origins: <span className="font-mono text-slate-200">http://localhost:5173</span> &amp; <span className="font-mono text-slate-200 break-all">{currentOrigin}</span>
            </div>
            <div>
              OAuth callback: <span className="font-mono text-slate-200">http://127.0.0.1:8787/v1/auth/google/callback</span> · Office Live: <span className="font-mono text-slate-200">:8899</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
