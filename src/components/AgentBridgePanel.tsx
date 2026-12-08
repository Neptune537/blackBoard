import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  KeyRound,
  Link2,
  LogOut,
  Pause,
  Play,
  PlusCircle,
  Radio,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  createAgentBridgeClient,
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_NAME,
  DEFAULT_BRIDGE_URL,
  formatAskAgentLabel,
  formatBridgeUnreachableMessage,
  loadSavedGoogleClientId,
  normalizeAgentName,
  normalizeBridgeUrl,
  saveGoogleClientId,
  type BridgeAuthResult,
  type BridgeHealthInfo,
  type BridgeMessage,
  type BridgeSessionInfo,
} from '../utils/agentBridge';
import {
  FIREBASE_PROJECT_ID,
  recordOperatorSessionMeta,
  signInWithFirebaseGoogle,
  signOutFirebase,
  syncOperatorProfile,
} from '../firebase';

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
  autoTickEnabled?: boolean;
  pollIntervalMs?: number;
  bridgeStreamMode?: 'idle' | 'sse' | 'poll' | 'sse+poll';
  bridgeTickCount?: number;
  lastBridgeTickAt?: number | null;
  onToggleAutoTick?: () => void;
  onChangePollInterval?: (ms: number) => void;
}

const ENV_GOOGLE_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';

export const AgentBridgePanel: React.FC<AgentBridgePanelProps> = ({
  agentName,
  onRenameAgent,
  bridgeState,
  onUpdateBridgeState,
  autoTickEnabled = true,
  pollIntervalMs = 3000,
  bridgeStreamMode = 'idle',
  bridgeTickCount = 0,
  lastBridgeTickAt = null,
  onToggleAutoTick,
  onChangePollInterval,
}) => {
  const displayAgent = normalizeAgentName(agentName);
  const [agentNameInput, setAgentNameInput] = useState(displayAgent);
  const [urlInput, setUrlInput] = useState(bridgeState.bridgeUrl || DEFAULT_BRIDGE_URL);
  const [manualClientId, setManualClientId] = useState<string>(() => loadSavedGoogleClientId());
  const [clientIdDraft, setClientIdDraft] = useState<string>(() => loadSavedGoogleClientId());
  const [operatorPasscode, setOperatorPasscode] = useState('');
  const [health, setHealth] = useState<BridgeHealthInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [roundTripVerified, setRoundTripVerified] = useState(false);

  // Real Cursor / Cloud Agent Turn Ingest quick tester
  const [ingestSource, setIngestSource] = useState('cursor-agent');
  const [ingestTicketKey, setIngestTicketKey] = useState('ROBO-101');
  const [ingestContent, setIngestContent] = useState(
    'Verified STM32 PID duty-cycle clamp and pushed 20 passing unit tests.',
  );
  const [copiedCmd, setCopiedCmd] = useState(false);

  const gisContainerRef = useRef<HTMLDivElement | null>(null);
  const [gisReady, setGisReady] = useState(false);
  const autoProbedRef = useRef(false);

  useEffect(() => {
    setAgentNameInput(displayAgent);
  }, [displayAgent]);

  const effectiveClientId =
    health?.googleClientId || ENV_GOOGLE_CLIENT_ID || manualClientId;
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';

  const handleFirebaseGoogleSignIn = async () => {
    setBusyAction('firebase-auth');
    setError(null);
    setNotice(null);
    try {
      const { user, firebaseIdToken, googleOAuthIdToken } = await signInWithFirebaseGoogle();
      const synced = await syncOperatorProfile(user, displayAgent).catch(() => null);
      if (synced?.preferredAgentName && synced.preferredAgentName !== displayAgent) {
        onRenameAgent(synced.preferredAgentName);
      }

      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const auth =
        health?.mode === 'external' && googleOAuthIdToken
          ? await client.exchangeGoogleIdToken(googleOAuthIdToken)
          : await client.exchangeFirebaseIdToken(firebaseIdToken);
      const sessionTitle = 'Blackboard Live Agent Inbox';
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
      ).catch(() => {});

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
      setBusyAction(null);
    }
  };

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
        } else if (info.reachable) {
          onRenameAgent(DEFAULT_AGENT_NAME);
        }
        if (!info.reachable) {
          if (!silentOnUnreachable) {
            setNotice(null);
            setError(info.error || formatBridgeUnreachableMessage(normalized));
          }
        } else {
          setNotice(
            `Office ready · ${info.agentName || DEFAULT_AGENT_NAME}. Sign in with Google to chat — no pair token.`,
          );
        }
      } catch (err) {
        setHealth({ reachable: false, error: formatBridgeUnreachableMessage(urlInput) });
        if (!silentOnUnreachable) {
          setError(err instanceof Error ? err.message : formatBridgeUnreachableMessage(urlInput));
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

  const handleOperatorAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = operatorPasscode.trim();
    if (trimmed.length < 8) {
      setError('Enter an operator passcode / ingest token of at least 8 characters.');
      return;
    }
    setBusyAction('operator_auth');
    setError(null);
    setNotice(null);
    try {
      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      const isClaim = !health?.operatorClaimed && !health?.envIngestTokenConfigured;
      const auth = isClaim
        ? await client.claimOperatorPasscode(trimmed)
        : await client.exchangeOperatorToken(trimmed);
      const session = await client.createSession(auth.sessionToken, {
        title: 'Blackboard Live Agent Inbox',
        workspace: 'blackboard',
        agentId: DEFAULT_AGENT_ID,
      });
      const messages = await client
        .listMessages(auth.sessionToken, session.sessionId)
        .catch(() => []);
      onUpdateBridgeState((prev) => ({
        ...prev,
        auth,
        session,
        messages,
      }));
      setOperatorPasscode('');
      setHealth((prev) => ({ ...(prev ?? { reachable: true, mode: 'builtin' }), reachable: true, operatorClaimed: true }));
      setNotice(
        `${isClaim ? 'Claimed operator token and opened' : 'Signed in and opened'} session with ${session.agentName || DEFAULT_AGENT_NAME}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operator authentication failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePushLiveAgentTurn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bridgeState.auth) return;
    if (ingestContent.trim().length < 2) {
      setError('Enter turn content to push into /v1/ingest/turn.');
      return;
    }
    setBusyAction('ingest');
    setError(null);
    try {
      const client = createAgentBridgeClient(bridgeState.bridgeUrl);
      await client.ingestAgentTurn(bridgeState.auth.sessionToken, {
        sessionId: bridgeState.session?.sessionId,
        source: ingestSource.trim() || 'cursor-agent',
        agentName: ingestSource === 'cursor-agent' ? 'Cursor Composer' : displayAgent,
        role: 'assistant',
        content: ingestContent.trim(),
        ticketKey: ingestTicketKey.trim() || undefined,
        mission: {
          id: `live-${ingestSource.trim() || 'cursor'}-${(ingestTicketKey.trim() || 'run').toLowerCase()}`,
          name: ingestSource === 'cursor-agent' ? 'Cursor Composer' : displayAgent,
          task: ingestContent.trim().slice(0, 120),
          status: 'running',
          progress: 82,
          etaSeconds: 18,
          gpuPercent: 28,
          vramGb: 4.4,
          hostNode: 'cursor-adapter',
        },
      });
      setRoundTripVerified(true);
      setNotice(
        `Ingested live ${ingestSource} turn into session, ticket ${ingestTicketKey || 'feed'}, and Mission Control.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Turn ingestion failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const adapterSnippet = `node scripts/agent-turn-adapter.mjs --url ${bridgeState.bridgeUrl} --token "$AGENT_INGEST_TOKEN" --source cursor-agent --ticket ${ingestTicketKey || 'ROBO-101'} --message "Tests passing; PR ready for review."`;

  const handleCopyAdapterCmd = async () => {
    try {
      await navigator.clipboard.writeText(adapterSnippet);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Ignore clipboard failure in restricted iframe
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
        agentId: DEFAULT_AGENT_ID,
      });
      onRenameAgent(session.agentName || DEFAULT_AGENT_NAME);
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
    void signOutFirebase().catch(() => {
      // Ignore sign-out errors if user was signed in via operator token only
    });
    onUpdateBridgeState((prev) => ({
      ...prev,
      auth: null,
      session: null,
      messages: [],
    }));
    setRoundTripVerified(false);
    setNotice('Signed out and cleared in-memory bridge session token.');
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
      className="hud-panel p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-cyan-300/75 font-mono">
            <Link2 className="w-3.5 h-3.5 text-cyan-300" />
            <span>Office Live Agent Bridge</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                bridgeState.session
                  ? 'text-emerald-300 font-medium'
                  : health?.reachable
                    ? 'text-cyan-200 font-medium'
                    : 'text-cyan-300/60 font-medium'
              }
            >
              {bridgeStatusText}
            </span>
          </div>
          <h2 className="hud-heading mt-1.5 text-lg font-bold text-cyan-50">
            Chat with {displayAgent}
          </h2>
          <p className="mt-1 text-sm text-cyan-200/70 max-w-2xl leading-relaxed">
            Happy path: Sign in with Google → chat {displayAgent}. Office auto-binds on the bridge;
            you never paste a pair token. Deep-link / QR is only for remote fallback.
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
              Display name (default Levi · &ldquo;{formatAskAgentLabel(displayAgent)}&rdquo;)
            </label>
            <input
              id="agent-name-settings-input"
              type="text"
              value={agentNameInput}
              onChange={(e) => setAgentNameInput(e.target.value)}
              placeholder={DEFAULT_AGENT_NAME}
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
          className="lg:col-span-7 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="bridge-url-input" className="block text-xs text-slate-400">
              Bridge URL (<span className="font-mono">VITE_BRIDGE_URL</span>)
            </label>
            <div className="flex items-center gap-1.5 text-[11px] font-mono">
              <button
                type="button"
                onClick={() => void handleCheckBridge(currentOrigin, false)}
                className={`px-2 py-0.5 border transition-colors ${
                  urlInput === currentOrigin
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                    : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/75 hover:text-cyan-100'
                }`}
              >
                Built-in Same-Origin (/v1)
              </button>
              <button
                type="button"
                onClick={() => void handleCheckBridge(DEFAULT_BRIDGE_URL, false)}
                className={`px-2 py-0.5 border transition-colors ${
                  urlInput === DEFAULT_BRIDGE_URL
                    ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-50'
                    : 'bg-[#04090D] border-cyan-500/25 text-cyan-300/75 hover:text-cyan-100'
                }`}
              >
                Local Office bridge
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              id="bridge-url-input"
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={DEFAULT_BRIDGE_URL}
              className="flex-1 px-3.5 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />

            <button
              type="submit"
              disabled={checking}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking Office…' : 'Check Office'}
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            Remote fallback: open a host QR / <span className="font-mono">blackboard://pair?bridge=…</span>{' '}
            deep link — still no token paste.
          </p>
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
            Local path: start the Office launcher, then Sign in with Google. Off-LAN: use the host QR /
            deep link.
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
              {/* Primary One-Click Firebase Google Sign-In */}
              <div className="hud-panel-sm p-3.5 text-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-cyan-100 font-medium">
                    Standard Google Sign-In
                  </span>
                  <span className="font-mono text-[10px] text-emerald-300">
                    FIREBASE · {FIREBASE_PROJECT_ID}
                  </span>
                </div>
                <p className="text-cyan-200/75 leading-relaxed">
                  One-click Google authentication verified server-side at <span className="font-mono text-cyan-100">POST /v1/auth/firebase</span> to open a live auto-ticking Bearer session immediately.
                </p>
                <button
                  type="button"
                  onClick={() => void handleFirebaseGoogleSignIn()}
                  disabled={busyAction === 'firebase-auth'}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {busyAction === 'firebase-auth' ? 'Signing in with Google…' : 'Continue with Google'}
                </button>
              </div>

              {effectiveClientId ? (
                <div className="space-y-2.5 rounded-lg bg-[#0B0F17] border border-slate-800 p-3">
                  <div className="text-[11px] font-mono text-slate-400">
                    Direct GIS Button (External Rust Bridge / <span className="text-slate-300">/v1/auth/google</span>)
                  </div>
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
                      className="px-3 py-1.5 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 whitespace-nowrap shrink-0"
                    >
                      Enable GIS Sign-In
                    </button>
                  </div>
                </form>
              )}

              {/* Built-in Same-Origin Bridge First-Run Operator Claim / Adapter Token Sign-In */}
              {health?.mode === 'builtin' && (
                <form
                  onSubmit={handleOperatorAuth}
                  className="hud-panel-sm p-3.5 text-xs space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-cyan-100 font-medium">
                      <KeyRound className="w-3.5 h-3.5 text-cyan-300" />
                      {!health.operatorClaimed && !health.envIngestTokenConfigured
                        ? 'First-Run Operator / Adapter Token Setup'
                        : 'Sign in with Operator / Ingest Token'}
                    </span>
                    <span className="font-mono text-[10px] text-emerald-300">BUILT-IN /v1</span>
                  </div>
                  <p className="text-cyan-200/70 leading-relaxed">
                    {!health.operatorClaimed && !health.envIngestTokenConfigured
                      ? 'Set a one-time operator passcode (hashed with scrypt on the server) to open a live auto-ticking session and push Cursor/cloud turns before Google OAuth is configured.'
                      : 'Enter your claimed operator passcode or server AGENT_INGEST_TOKEN to open a Bearer-authenticated live session.'}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <label htmlFor="operator-passcode-input" className="sr-only">
                      Operator passcode or AGENT_INGEST_TOKEN
                    </label>
                    <input
                      id="operator-passcode-input"
                      type="password"
                      value={operatorPasscode}
                      onChange={(e) => setOperatorPasscode(e.target.value)}
                      placeholder="Min 8 chars (e.g., studio-ops-token-2026)"
                      className="flex-1 px-3 py-1.5 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'operator_auth'}
                      className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-400 text-[#050A0E] hover:bg-emerald-300 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {busyAction === 'operator_auth'
                        ? 'Authenticating…'
                        : !health.operatorClaimed && !health.envIngestTokenConfigured
                          ? 'Claim & Open Session'
                          : 'Sign In & Open Session'}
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
                <div className="flex items-center justify-between text-slate-400">
                  <span>Auto-Tick Feed Stream</span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-emerald-300">
                    <Radio className="w-3 h-3" />
                    {autoTickEnabled
                      ? `${bridgeStreamMode.toUpperCase()} · ${Math.round(pollIntervalMs / 1000)}s (${bridgeTickCount} ticks)`
                      : 'PAUSED'}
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
                    {onToggleAutoTick && (
                      <button
                        type="button"
                        onClick={onToggleAutoTick}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20"
                      >
                        {autoTickEnabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {autoTickEnabled ? 'Pause Auto-Tick' : 'Resume Auto-Tick'}
                      </button>
                    )}
                    {onChangePollInterval && (
                      <select
                        aria-label="Bridge inbox auto-tick interval"
                        value={pollIntervalMs}
                        onChange={(e) => onChangePollInterval(Number(e.target.value))}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0B0F17] border border-slate-700 font-mono text-xs text-slate-200"
                      >
                        <option value={2000}>2s poll</option>
                        <option value={3000}>3s poll</option>
                        <option value={5000}>5s poll</option>
                        <option value={10000}>10s poll</option>
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={busyAction === 'refresh'}
                      onClick={handleRefreshMessages}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Sync Now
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
                  <div className="flex items-center justify-between text-[11px] font-mono text-cyan-300/70">
                    <span>Live Session Inbox ({bridgeState.messages.length} turns)</span>
                    {lastBridgeTickAt && (
                      <span>
                        Last tick: {new Date(lastBridgeTickAt).toLocaleTimeString()}
                      </span>
                    )}
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-2 rounded-lg bg-[#0B0F17] border border-slate-800 p-3">
                    {bridgeState.messages.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Auto-tick active. Send a message below or push a real Cursor/cloud agent turn on the right—turns stream in automatically.
                      </p>
                    ) : (
                      bridgeState.messages.map((msg) => (
                        <div key={msg.id} className="text-xs space-y-0.5">
                          <div className="font-mono text-[10px] text-cyan-400/75">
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
                      Message bridge session
                    </label>
                    <input
                      id="bridge-message-input"
                      type="text"
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      placeholder={`Send message to ${displayAgent} session…`}
                      className="flex-1 px-3 py-2 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'send'}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 whitespace-nowrap shrink-0"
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

          {/* Cursor / Cloud Agent Turn Ingestion & CLI Adapter */}
          <div className="hud-panel-sm p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-cyan-100">
                <Activity className="w-3.5 h-3.5 text-cyan-300" />
                Cursor &amp; Cloud Agent Turn Adapter (<span className="font-mono text-cyan-300">/v1/ingest/turn</span>)
              </span>
              <button
                type="button"
                onClick={handleCopyAdapterCmd}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono border border-cyan-500/30 text-cyan-200 hover:bg-cyan-500/15"
              >
                {copiedCmd ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                {copiedCmd ? 'Copied CLI' : 'Copy CLI'}
              </button>
            </div>

            <pre className="p-2.5 bg-[#04090D] border border-cyan-500/20 font-mono text-[11px] text-cyan-200/85 overflow-x-auto">
              {adapterSnippet}
            </pre>

            {bridgeState.auth && health?.mode === 'builtin' && (
              <form onSubmit={handlePushLiveAgentTurn} className="space-y-2 pt-1">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="ingest-source-input" className="block text-[11px] font-mono text-cyan-300/75 mb-1">
                      Agent Source
                    </label>
                    <input
                      id="ingest-source-input"
                      type="text"
                      value={ingestSource}
                      onChange={(e) => setIngestSource(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-[#04090D] border border-cyan-500/25 font-mono text-xs text-cyan-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="ingest-ticket-input" className="block text-[11px] font-mono text-cyan-300/75 mb-1">
                      Linked Ticket Key
                    </label>
                    <input
                      id="ingest-ticket-input"
                      type="text"
                      value={ingestTicketKey}
                      onChange={(e) => setIngestTicketKey(e.target.value.toUpperCase())}
                      className="w-full px-2.5 py-1.5 bg-[#04090D] border border-cyan-500/25 font-mono text-xs text-cyan-50"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor="ingest-content-input" className="sr-only">
                    Agent turn summary
                  </label>
                  <input
                    id="ingest-content-input"
                    type="text"
                    value={ingestContent}
                    onChange={(e) => setIngestContent(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 bg-[#04090D] border border-cyan-500/25 text-xs text-cyan-50"
                  />
                  <button
                    type="submit"
                    disabled={busyAction === 'ingest'}
                    className="px-3 py-1.5 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {busyAction === 'ingest' ? 'Pushing…' : 'Push Live Turn'}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="text-[11px] text-slate-400 leading-relaxed space-y-1">
            <div>
              Allowed OAuth origins: <span className="font-mono text-slate-200">http://localhost:5173</span> &amp; <span className="font-mono text-slate-200 break-all">{currentOrigin}</span>
            </div>
            <div>
              OAuth callback: <span className="font-mono text-slate-200">http://127.0.0.1:8787/v1/auth/google/callback</span> · Persistence: <span className="font-mono text-cyan-300">./data/blackboard-state.json</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
