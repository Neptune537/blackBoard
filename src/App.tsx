import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Cpu,
  FolderPlus,
  LogIn,
  ShieldAlert,
  Sparkles,
  UserCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { ActiveBridgeState } from './components/AgentBridgePanel';
import { BlackboardCanvas } from './components/BlackboardCanvas';
import { BiometricStepUpModal } from './components/BiometricStepUpModal';
import { GenerativeCardDeck } from './components/GenerativeCardDeck';
import { GoogleAuthModal } from './components/GoogleAuthModal';
import { HolographicCoreHud } from './components/HolographicCoreHud';
import { JarvisCommandModal } from './components/JarvisCommandModal';
import { MissionControlView, type OfficeChromeState } from './components/MissionControlView';
import { SecurityAuditView } from './components/SecurityAuditView';
import { SharedDocsPanel } from './components/SharedDocsPanel';
import { SpatialViewfinder3D } from './components/SpatialViewfinder3D';
import { TicketsView } from './components/TicketsView';
import {
  createAgentBridgeClient,
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_NAME,
  formatAskAgentLabel,
  loadSavedAgentName,
  normalizeBridgeMessages,
  parseBridgeDeepLink,
  saveAgentName,
} from './utils/agentBridge';
import {
  bridgeMessageToFeedEvent,
  computePollBackoffMs,
  diffNewBridgeMessages,
  resolveDefaultBridgeUrl,
} from './utils/agentFeedTicker';
import { computeProjectCounts, upsertTicket } from './utils/ticketLogic';
import {
  auth as firebaseAuth,
  isInteractiveSignInInProgress,
  recordOperatorSessionMeta,
  savePreferredAgentNameToProfile,
  subscribeToFirebaseAuth,
  syncOperatorProfile,
} from './firebase';
import type {
  AppTab,
  AuditLogEntry,
  AvatarUser,
  GenerativeCadCard,
  GenerativeCard,
  GenerativeDiffCard,
  HostTelemetry,
  PermissionGate,
  Project,
  QueuedOfflineCommand,
  SharedDocument,
  SketchStroke,
  SubAgentMission,
  TicketKind,
  TicketPriority,
  UnifiedFeedEvent,
  WorkItem,
  WorkspaceState,
} from './types/blackboard';
import {
  generateDeviceEnclaveKeypair,
  signGateDecisionLocally,
  signPairingChallenge,
  type PairedDeviceKey,
} from './utils/enclaveCrypto';
import {
  loadLocalWorkspaceSnapshot,
  loadOfflineCommandQueue,
  saveLocalWorkspaceSnapshot,
  saveOfflineCommandQueue,
} from './utils/localCache';
import {
  enqueueOfflineCommand,
  mergeStrokeIdempotent,
  removeStrokeById,
  updateQueuedCommandStatus,
  upsertAvatarClamped,
  upsertDocumentLww,
} from './utils/workspaceLogic';

const SELF_AVATAR_ID = `peer-${Math.random().toString(36).slice(2, 6)}`;

const INITIAL_SELF_AVATAR: AvatarUser = {
  id: SELF_AVATAR_ID,
  name: 'You (Operator)',
  role: 'Mission Lead',
  color: '#38BDF8',
  visorColor: '#BAE6FD',
  x: 0.2,
  z: 2.3,
  rotationY: Math.PI,
  status: 'sketching',
  isSelf: true,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('issues');

  // Multi-project & Ticketing state (Azure DevOps / GitHub Issues model)
  const [projects, setProjects] = useState<Project[]>([]);
  const [tickets, setTickets] = useState<WorkItem[]>([]);
  const [feedEvents, setFeedEvents] = useState<UnifiedFeedEvent[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const [activeTicketContext, setActiveTicketContext] = useState<WorkItem | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projectKeyInput, setProjectKeyInput] = useState('');
  const [projectNameInput, setProjectNameInput] = useState('');
  const [projectRepoInput, setProjectRepoInput] = useState('');
  const [projectError, setProjectError] = useState<string | null>(null);

  // Core workspace state synced with WebSocket server + IndexedDB local-first cache
  const [strokes, setStrokes] = useState<SketchStroke[]>([]);
  const [documents, setDocuments] = useState<SharedDocument[]>([]);
  const [avatars, setAvatars] = useState<AvatarUser[]>([INITIAL_SELF_AVATAR]);
  const [backdropUrl, setBackdropUrl] = useState<string | null>(
    '/src/assets/images/sample_pcb_bench_1796512656846.jpg',
  );
  const [gates, setGates] = useState<PermissionGate[]>([]);
  const [missions, setMissions] = useState<SubAgentMission[]>([]);
  const [cards, setCards] = useState<GenerativeCard[]>([]);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [telemetry, setTelemetry] = useState<HostTelemetry | null>(null);
  const [officeChrome, setOfficeChrome] = useState<OfficeChromeState | null>(null);

  // Offline / Local-First Queue state
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const isOffline = simulatedOffline || browserOffline;
  const [wsConnected, setWsConnected] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineCommand[]>([]);

  // Zero-trust ECDSA enclave state
  const [deviceKey, setDeviceKey] = useState<PairedDeviceKey | null>(null);
  const [pairingStatus, setPairingStatus] = useState<'pairing' | 'paired' | 'error'>('pairing');

  // Customizable personal agent name (persisted locally + synced to Firestore when signed in)
  const [agentName, setAgentName] = useState<string>(() => loadSavedAgentName());
  const handleRenameAgent = useCallback((nextName: string) => {
    const saved = saveAgentName(nextName);
    setAgentName(saved);
    if (firebaseAuth.currentUser) {
      void savePreferredAgentNameToProfile(firebaseAuth.currentUser, saved).catch(() => {
        // Keep local preference even if Firestore profile is offline
      });
    }
  }, []);

  // Office Live / Built-in studio_website_agent_bridge state (session_token kept strictly in React memory)
  const [bridgeState, setBridgeState] = useState<ActiveBridgeState>(() => {
    const fromDeepLink =
      typeof window !== 'undefined' ? parseBridgeDeepLink(window.location) : { source: 'none' as const };
    return {
      bridgeUrl:
        fromDeepLink.bridgeUrl ||
        resolveDefaultBridgeUrl(
          import.meta.env.VITE_BRIDGE_URL as string | undefined,
          typeof window !== 'undefined' ? window.location.origin : undefined,
        ),
      auth: null,
      session: null,
      messages: [],
    };
  });

  // Auto-restore Firebase Google sign-in across reloads and open a live bridge session (default agent levi)
  const bridgeAuthPresentRef = useRef(false);
  useEffect(() => {
    bridgeAuthPresentRef.current = Boolean(bridgeState.auth);
  }, [bridgeState.auth]);

  useEffect(() => {
    const unsubscribe = subscribeToFirebaseAuth((fbUser) => {
      if (!fbUser || !fbUser.emailVerified || isInteractiveSignInInProgress()) return;
      void (async () => {
        try {
          const synced = await syncOperatorProfile(fbUser, loadSavedAgentName()).catch(() => null);
          if (synced?.preferredAgentName) {
            const saved = saveAgentName(synced.preferredAgentName);
            setAgentName(saved);
          }
          if (bridgeAuthPresentRef.current) return;
          const idToken = await fbUser.getIdToken();
          const defaultUrl = resolveDefaultBridgeUrl(
            import.meta.env.VITE_BRIDGE_URL as string | undefined,
            typeof window !== 'undefined' ? window.location.origin : undefined,
          );
          const client = createAgentBridgeClient(
            bridgeState.bridgeUrl || defaultUrl,
          );
          const authRes = await client.exchangeFirebaseIdToken(idToken);
          const sessionTitle = 'Blackboard HUD Session';
          const session = await client.createSession(authRes.sessionToken, {
            title: sessionTitle,
            workspace: 'blackboard',
            agentId: DEFAULT_AGENT_ID,
          });
          const messages = await client
            .listMessages(authRes.sessionToken, session.sessionId)
            .catch(() => []);
          const discovered = session.agentName || authRes.agentName || DEFAULT_AGENT_NAME;
          setAgentName(saveAgentName(discovered));
          void recordOperatorSessionMeta(
            fbUser,
            session.sessionId,
            sessionTitle,
            client.baseUrl,
          ).catch(() => {});
          setBridgeState((prev) =>
            prev.auth
              ? prev
              : {
                  ...prev,
                  bridgeUrl: client.baseUrl,
                  auth: authRes,
                  session,
                  messages,
                },
          );
        } catch {
          // Non-fatal: user can still sign in manually from the Google Sign-In dialog
        }
      })();
    });
    return unsubscribe;
    // Intentionally once on mount; bridge URL deep-link may update separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live Auto-Tick Feed state (SSE + resilient smart polling for external REST-only bridges)
  const [sseConnected, setSseConnected] = useState(false);
  const [autoTickEnabled, setAutoTickEnabled] = useState(true);
  const [pollIntervalMs, setPollIntervalMs] = useState(3000);
  const [bridgeStreamMode, setBridgeStreamMode] = useState<'idle' | 'sse' | 'poll' | 'sse+poll'>('idle');
  const [feedTickCount, setFeedTickCount] = useState(0);
  const [lastFeedTickAt, setLastFeedTickAt] = useState<number | null>(null);
  const [bridgeTickCount, setBridgeTickCount] = useState(0);
  const [lastBridgeTickAt, setLastBridgeTickAt] = useState<number | null>(null);

  // Interactive modals, HUD core docking & notices
  const [jarvisModalOpen, setJarvisModalOpen] = useState(false);
  const [googleAuthModalOpen, setGoogleAuthModalOpen] = useState(false);
  const [coreDocked, setCoreDocked] = useState(false);
  const [jarvisInitialPrompt, setJarvisInitialPrompt] = useState('');
  const [jarvisAttachedSnapshot, setJarvisAttachedSnapshot] = useState<string | null>(null);
  const [isJarvisBusy, setIsJarvisBusy] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);

  // Remote/fallback deep-link only: blackboard://pair?bridge=… or ?bridge= on HTTPS.
  // Never used as the local happy path; does not solicit pair-token paste.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const applyDeepLink = (raw: string | Location) => {
      const parsed = parseBridgeDeepLink(raw);
      if (!parsed.bridgeUrl) return;
      setBridgeState((prev) =>
        prev.bridgeUrl === parsed.bridgeUrl ? prev : { ...prev, bridgeUrl: parsed.bridgeUrl! },
      );
      setBannerNotice({
        kind: 'info',
        text: 'Opened Office via deep link / QR. Sign in with Google to chat Levi — no pair token paste.',
      });
      setGoogleAuthModalOpen(true);
    };

    applyDeepLink(window.location);

    const onMessage = (event: MessageEvent) => {
      if (typeof event.data === 'string' && event.data.toLowerCase().startsWith('blackboard:')) {
        applyDeepLink(event.data);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Selected 3D CAD card & camera focus for Spatial Viewfinder
  const [activeCadCard, setActiveCadCard] = useState<GenerativeCadCard | null>(null);
  const [spatialPreset, setSpatialPreset] = useState<'overview' | 'cad'>('overview');

  // Permission gate biometric step-up state
  const [signingGateId, setSigningGateId] = useState<string | null>(null);
  const [biometricRequest, setBiometricRequest] = useState<{
    gate: PermissionGate;
    decision: 'approved' | 'modified';
    payloadText: string;
  } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenMirrorRef = useRef<HTMLCanvasElement | null>(null);
  const flushingRef = useRef(false);

  // Keep a persistent offscreen mirror of the 2D canvas so Spatial 3D always displays live strokes
  const handleCanvasReady = useCallback((canvas: HTMLCanvasElement | null) => {
    liveCanvasRef.current = canvas;
    if (canvas) {
      if (!offscreenMirrorRef.current) {
        const off = document.createElement('canvas');
        off.width = canvas.width;
        off.height = canvas.height;
        offscreenMirrorRef.current = off;
      }
      const ctx = offscreenMirrorRef.current.getContext('2d');
      ctx?.drawImage(canvas, 0, 0);
    }
  }, []);

  useEffect(() => {
    const src = liveCanvasRef.current;
    const dst = offscreenMirrorRef.current;
    if (src && dst) {
      const ctx = dst.getContext('2d');
      ctx?.drawImage(src, 0, 0);
    }
  }, [strokes, backdropUrl]);

  // Listen to browser online/offline events
  useEffect(() => {
    const onOnline = () => setBrowserOffline(false);
    const onOffline = () => setBrowserOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Load local-first IndexedDB cache immediately on boot
  useEffect(() => {
    loadLocalWorkspaceSnapshot().then((cached) => {
      if (!cached) return;
      setStrokes((prev) => (prev.length === 0 ? cached.strokes : prev));
      setDocuments((prev) => (prev.length === 0 ? cached.documents : prev));
      setCards((prev) => (prev.length === 0 ? cached.cards : prev));
    });
    loadOfflineCommandQueue().then((queued) => {
      if (queued.length > 0) setOfflineQueue(queued);
    });
  }, []);

  // Persist workspace snapshot locally whenever core items update
  useEffect(() => {
    if (strokes.length === 0 && documents.length === 0 && cards.length === 0) return;
    const summaryNodes = cards.flatMap((c) => (c.type === 'summary' ? c.memoryNodes : []));
    const summaryEdges = cards.flatMap((c) => (c.type === 'summary' ? c.memoryEdges : []));
    void saveLocalWorkspaceSnapshot({
      strokes,
      documents,
      cards,
      memoryNodes: summaryNodes,
      memoryEdges: summaryEdges,
    });
  }, [strokes, documents, cards]);

  // Persist offline queue locally
  useEffect(() => {
    void saveOfflineCommandQueue(offlineQueue);
  }, [offlineQueue]);

  // Pair Web Crypto ECDSA P-256 enclave key with server
  const pairNewDeviceKey = useCallback(async () => {
    setPairingStatus('pairing');
    try {
      const generated = await generateDeviceEnclaveKeypair();
      const challenge = `pair:${generated.deviceId}:${Date.now()}`;
      const signatureBase64 = await signPairingChallenge(generated, challenge);
      const res = await fetch('/api/device/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: generated.deviceId,
          publicKeyJwk: generated.publicKeyJwk,
          challenge,
          signatureBase64,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Device pairing failed.');
      }
      setDeviceKey(generated);
      setPairingStatus('paired');
      if (data.auditEntry) {
        setAuditLog((prev) =>
          prev.some((e) => e.id === data.auditEntry.id) ? prev : [...prev, data.auditEntry],
        );
      }
    } catch (err) {
      setPairingStatus('error');
      setBannerNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to pair enclave key.',
      });
    }
  }, []);

  useEffect(() => {
    void pairNewDeviceKey();
  }, [pairNewDeviceKey]);

  // Real-time WebSocket connection & initial state hydration
  const sendWs = useCallback(
    (event: string, payload: unknown) => {
      if (isOffline) return;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event, payload }));
      }
    },
    [isOffline],
  );

  useEffect(() => {
    if (isOffline) {
      wsRef.current?.close();
      wsRef.current = null;
      setWsConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;

    const hydrateFromWorkspace = (wsState: WorkspaceState, nextTelemetry?: HostTelemetry) => {
      setProjects(wsState.projects ?? []);
      setTickets(wsState.tickets ?? []);
      setFeedEvents(wsState.feedEvents ?? []);
      setStrokes(wsState.strokes);
      setDocuments(wsState.documents);
      setBackdropUrl(wsState.backdropUrl);
      setGates(wsState.gates);
      setMissions(wsState.missions);
      setCards(wsState.cards);
      setAuditLog(wsState.auditLog);
      setAvatars(() => {
        let merged = wsState.avatars;
        merged = upsertAvatarClamped(merged, INITIAL_SELF_AVATAR);
        return merged;
      });
      if (nextTelemetry) setTelemetry(nextTelemetry);
      const firstCad = wsState.cards.find((c): c is GenerativeCadCard => c.type === 'cad');
      if (firstCad) {
        setActiveCadCard((prev) => prev ?? firstCad);
      }
    };

    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        setWsConnected(true);
        ws.send(JSON.stringify({ event: 'avatar:upsert', payload: INITIAL_SELF_AVATAR }));
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          switch (msg.event) {
            case 'workspace:init':
              hydrateFromWorkspace(msg.payload.workspace, msg.payload.telemetry);
              break;
            case 'project:created':
              setProjects((prev) =>
                prev.some((p) => p.id === msg.payload.id) ? prev : [...prev, msg.payload],
              );
              break;
            case 'ticket:created':
            case 'ticket:updated':
              setTickets((prev) => upsertTicket(prev, msg.payload));
              break;
            case 'feed:appended':
              setFeedEvents((prev) =>
                prev.some((e) => e.id === msg.payload.id)
                  ? prev
                  : [msg.payload, ...prev].slice(0, 60),
              );
              break;
            case 'stroke:add':
              setStrokes((prev) => mergeStrokeIdempotent(prev, msg.payload));
              break;
            case 'stroke:remove':
              setStrokes((prev) => removeStrokeById(prev, msg.payload.id));
              break;
            case 'strokes:clear':
              setStrokes([]);
              break;
            case 'backdrop:set':
              setBackdropUrl(msg.payload.backdropUrl);
              break;
            case 'doc:upsert':
              setDocuments((prev) => upsertDocumentLww(prev, msg.payload));
              break;
            case 'avatar:upsert':
              setAvatars((prev) => upsertAvatarClamped(prev, msg.payload));
              break;
            case 'avatar:remove':
              setAvatars((prev) => prev.filter((a) => a.id !== msg.payload.id));
              break;
            case 'card:created':
              setCards((prev) =>
                prev.some((c) => c.id === msg.payload.id) ? prev : [msg.payload, ...prev],
              );
              break;
            case 'gate:created':
              setGates((prev) =>
                prev.some((g) => g.id === msg.payload.id) ? prev : [msg.payload, ...prev],
              );
              break;
            case 'gate:updated':
              setGates((prev) =>
                prev.map((g) => (g.id === msg.payload.id ? msg.payload : g)),
              );
              break;
            case 'missions:updated':
              setMissions(msg.payload);
              break;
            case 'audit:appended':
              setAuditLog((prev) =>
                prev.some((e) => e.id === msg.payload.id) ? prev : [...prev, msg.payload],
              );
              break;
            default:
              break;
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    // Fast REST fallback hydration alongside WS connect
    fetch('/api/workspace/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.workspace) {
          hydrateFromWorkspace(data.workspace, data.telemetry);
        }
      })
      .catch(() => {
        // Offline cache already loaded
      });

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [isOffline]);

  // Poll host telemetry periodically while online (low frequency 8s)
  useEffect(() => {
    if (isOffline) return;
    const id = window.setInterval(() => {
      fetch('/api/telemetry')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.telemetry) setTelemetry(data.telemetry);
          if (data?.missions) setMissions(data.missions);
        })
        .catch(() => {});
    }, 8000);
    return () => clearInterval(id);
  }, [isOffline]);

  // Live Server-Sent Events (/api/feed/stream) for instant Cursor/cloud agent turns & telemetry
  useEffect(() => {
    if (isOffline || !autoTickEnabled || typeof EventSource === 'undefined') {
      setSseConnected(false);
      return;
    }

    const es = new EventSource('/api/feed/stream?project_id=all');

    es.onopen = () => {
      setSseConnected(true);
    };

    es.addEventListener('snapshot', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data);
        if (Array.isArray(data.events)) {
          setFeedEvents((prev) => {
            const byId = new Map<string, UnifiedFeedEvent>();
            for (const item of [...data.events, ...prev]) {
              if (item && typeof item.id === 'string' && !byId.has(item.id)) {
                byId.set(item.id, item);
              }
            }
            return Array.from(byId.values())
              .sort((a, b) => b.timestamp - a.timestamp)
              .slice(0, 80);
          });
        }
        if (Array.isArray(data.missions)) setMissions(data.missions);
        if (data.telemetry) setTelemetry(data.telemetry);
        setFeedTickCount((c) => c + 1);
        setLastFeedTickAt(Date.now());
      } catch {
        // Ignore malformed SSE snapshot
      }
    });

    es.addEventListener('feed', (evt) => {
      try {
        const entry = JSON.parse((evt as MessageEvent).data) as UnifiedFeedEvent;
        if (entry && entry.id) {
          setFeedEvents((prev) =>
            prev.some((e) => e.id === entry.id) ? prev : [entry, ...prev].slice(0, 80),
          );
          setFeedTickCount((c) => c + 1);
          setLastFeedTickAt(Date.now());
        }
      } catch {
        // Ignore malformed SSE feed frame
      }
    });

    es.addEventListener('missions', (evt) => {
      try {
        const nextMissions = JSON.parse((evt as MessageEvent).data) as SubAgentMission[];
        if (Array.isArray(nextMissions)) {
          setMissions(nextMissions);
          setFeedTickCount((c) => c + 1);
          setLastFeedTickAt(Date.now());
        }
      } catch {
        // Ignore
      }
    });

    es.addEventListener('telemetry', (evt) => {
      try {
        const nextTel = JSON.parse((evt as MessageEvent).data) as HostTelemetry;
        if (nextTel && typeof nextTel.cpuPercent === 'number') {
          setTelemetry(nextTel);
          setFeedTickCount((c) => c + 1);
          setLastFeedTickAt(Date.now());
        }
      } catch {
        // Ignore
      }
    });

    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      setSseConnected(false);
      es.close();
    };
  }, [isOffline, autoTickEnabled]);

  // Auto-Tick Bridge Session Engine: SSE push (when supported) + resilient smart polling
  const selectedProjectRef = useRef(selectedProjectId);
  selectedProjectRef.current = selectedProjectId;
  const agentNameRef = useRef(agentName);
  agentNameRef.current = agentName;

  useEffect(() => {
    const authToken = bridgeState.auth?.sessionToken;
    const sessionId = bridgeState.session?.sessionId;
    const bridgeUrl = bridgeState.bridgeUrl;

    if (!authToken || !sessionId || isOffline || !autoTickEnabled) {
      setBridgeStreamMode('idle');
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let consecutiveErrors = 0;
    let sessionEs: EventSource | null = null;
    let hasSse = false;

    const client = createAgentBridgeClient(bridgeUrl);

    const mergeIncomingMessages = (incomingRaw: unknown) => {
      const normalized = normalizeBridgeMessages(incomingRaw);
      if (normalized.length === 0) return;

      setBridgeState((prev) => {
        if (prev.session?.sessionId !== sessionId) return prev;
        const { merged, added } = diffNewBridgeMessages(prev.messages, normalized);
        if (added.length === 0) return prev;

        // Automatically surface new external/built-in bridge turns into the Unified Activity Feed
        const targetProjectId =
          selectedProjectRef.current !== 'all' ? selectedProjectRef.current : 'proj-offc';
        const newFeedItems = added.map((m) =>
          bridgeMessageToFeedEvent(m, {
            sessionId,
            agentName: agentNameRef.current,
            projectId: targetProjectId,
          }),
        );
        setFeedEvents((prevFeed) => {
          const existingIds = new Set(prevFeed.map((e) => e.id));
          const unique = newFeedItems.filter((item) => !existingIds.has(item.id));
          if (unique.length === 0) return prevFeed;
          return [...unique.reverse(), ...prevFeed].slice(0, 80);
        });

        return { ...prev, messages: merged };
      });
    };

    // 1. Attempt SSE subscription via short-lived single-use stream ticket
    void (async () => {
      if (typeof EventSource === 'undefined') return;
      const ticket = await client.issueStreamTicket(authToken, sessionId);
      if (cancelled || !ticket) return;
      const url = `${client.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/stream?ticket=${encodeURIComponent(ticket)}`;
      sessionEs = new EventSource(url);
      sessionEs.onopen = () => {
        if (!cancelled) {
          hasSse = true;
          setBridgeStreamMode('sse+poll');
        }
      };
      sessionEs.addEventListener('snapshot', (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data);
          mergeIncomingMessages(payload);
          setBridgeTickCount((c) => c + 1);
          setLastBridgeTickAt(Date.now());
        } catch {
          // Ignore
        }
      });
      sessionEs.addEventListener('message', (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data);
          mergeIncomingMessages([payload]);
          setBridgeTickCount((c) => c + 1);
          setLastBridgeTickAt(Date.now());
          setFeedTickCount((c) => c + 1);
          setLastFeedTickAt(Date.now());
        } catch {
          // Ignore
        }
      });
      sessionEs.onerror = () => {
        hasSse = false;
        if (!cancelled) setBridgeStreamMode('poll');
      };
    })();

    // 2. Resilient auto-poll fallback & reconciler (works with ANY external Rust bridge)
    const runPoll = async () => {
      if (cancelled) return;
      setBridgeStreamMode(hasSse ? 'sse+poll' : 'poll');
      try {
        const msgs = await client.listMessages(authToken, sessionId);
        if (!cancelled) {
          consecutiveErrors = 0;
          mergeIncomingMessages(msgs);
          setBridgeTickCount((c) => c + 1);
          setLastBridgeTickAt(Date.now());
        }
      } catch {
        consecutiveErrors += 1;
      } finally {
        if (!cancelled) {
          const nextDelay = computePollBackoffMs(pollIntervalMs, consecutiveErrors);
          pollTimer = window.setTimeout(() => {
            void runPoll();
          }, nextDelay);
        }
      }
    };

    pollTimer = window.setTimeout(() => {
      void runPoll();
    }, 800);

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      sessionEs?.close();
    };
  }, [
    bridgeState.auth?.sessionToken,
    bridgeState.session?.sessionId,
    bridgeState.bridgeUrl,
    isOffline,
    autoTickEnabled,
    pollIntervalMs,
  ]);

  // Dispatch a command directly to the agent API
  const executeJarvisCommand = useCallback(
    async (payload: { prompt: string; mode: 'voice' | 'text' | 'sketch'; imageSnapshot?: string }) => {
      setIsJarvisBusy(true);
      setBannerNotice(null);
      try {
        const res = await fetch('/api/jarvis/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: payload.prompt,
            mode: payload.mode,
            imageDataUrl: payload.imageSnapshot,
            agentName,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `${agentName} could not process the command.`);
        }
        if (data.card) {
          setCards((prev) =>
            prev.some((c) => c.id === data.card.id) ? prev : [data.card, ...prev],
          );
          if (data.card.type === 'cad') {
            setActiveCadCard(data.card);
          }
        }
        if (data.createdGate) {
          setGates((prev) =>
            prev.some((g) => g.id === data.createdGate.id) ? prev : [data.createdGate, ...prev],
          );
          setBannerNotice({
            kind: 'info',
            text: `${agentName} generated a card and queued a new permission gate: "${data.createdGate.title}".`,
          });
        } else {
          setBannerNotice({
            kind: 'success',
            text: `${agentName} synthesized "${data.card?.title || 'response'}" into your interactive feed.`,
          });
        }
        return true;
      } catch (err) {
        setBannerNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : `${agentName} command failed.`,
        });
        return false;
      } finally {
        setIsJarvisBusy(false);
      }
    },
    [agentName],
  );

  // Auto-flush offline elevator command queue when mesh reconnects
  useEffect(() => {
    if (isOffline || flushingRef.current) return;
    const pending = offlineQueue.filter((c) => c.status === 'queued');
    if (pending.length === 0) return;

    flushingRef.current = true;
    (async () => {
      for (const cmd of pending) {
        setOfflineQueue((prev) => updateQueuedCommandStatus(prev, cmd.id, 'syncing'));
        const ok = await executeJarvisCommand({
          prompt: cmd.prompt,
          mode: cmd.mode,
          imageSnapshot: cmd.imageSnapshot,
        });
        setOfflineQueue((prev) =>
          updateQueuedCommandStatus(prev, cmd.id, ok ? 'executed' : 'failed'),
        );
      }
      flushingRef.current = false;
    })();
  }, [isOffline, offlineQueue, executeJarvisCommand]);

  const handleSubmitJarvisCommand = async (payload: {
    prompt: string;
    mode: 'voice' | 'text' | 'sketch';
    imageSnapshot?: string;
    routeToBridge?: boolean;
  }) => {
    if (payload.routeToBridge && bridgeState.auth && bridgeState.session && !isOffline) {
      setIsJarvisBusy(true);
      setBannerNotice(null);
      try {
        const client = createAgentBridgeClient(bridgeState.bridgeUrl);
        const returned = await client.sendMessage(
          bridgeState.auth.sessionToken,
          bridgeState.session.sessionId,
          payload.prompt,
        );
        setBridgeState((prev) => ({
          ...prev,
          messages:
            returned.length > 0
              ? returned
              : [
                  ...prev.messages,
                  {
                    id: `local-${Date.now()}`,
                    role: 'user',
                    content: payload.prompt,
                    createdAt: Date.now(),
                  },
                ],
        }));
        setBannerNotice({
          kind: 'success',
          text: `Sent message to Office Live bridge session ${bridgeState.session.sessionId}.`,
        });
      } catch (err) {
        setBannerNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to send to Office Live bridge.',
        });
      } finally {
        setIsJarvisBusy(false);
      }
      return;
    }

    if (isOffline) {
      const queued: QueuedOfflineCommand = {
        id: `qcmd-${Date.now()}`,
        prompt: payload.prompt,
        mode: payload.mode,
        queuedAt: Date.now(),
        status: 'queued',
        imageSnapshot: payload.imageSnapshot,
      };
      setOfflineQueue((prev) => enqueueOfflineCommand(prev, queued));
      setBannerNotice({
        kind: 'info',
        text: 'Saved to local IndexedDB queue. Will execute automatically when mesh reconnects.',
      });
      return;
    }
    await executeJarvisCommand(payload);
  };

  // Board handlers
  const handleAddStroke = (stroke: SketchStroke) => {
    setStrokes((prev) => mergeStrokeIdempotent(prev, stroke));
    sendWs('stroke:add', stroke);
  };

  const handleUndoStroke = () => {
    const last = strokes[strokes.length - 1];
    if (!last) return;
    setStrokes((prev) => removeStrokeById(prev, last.id));
    sendWs('stroke:remove', { id: last.id });
  };

  const handleClearStrokes = () => {
    setStrokes([]);
    sendWs('strokes:clear', {});
  };

  const handleBackdropChange = (url: string | null) => {
    setBackdropUrl(url);
    sendWs('backdrop:set', { backdropUrl: url });
  };

  const handleUpsertDoc = (doc: SharedDocument) => {
    setDocuments((prev) => upsertDocumentLww(prev, doc));
    sendWs('doc:upsert', doc);
  };

  const handleMoveSelfAvatar = useCallback(
    (x: number, z: number, rotationY: number) => {
      const next: AvatarUser = { ...INITIAL_SELF_AVATAR, x, z, rotationY };
      setAvatars((prev) => upsertAvatarClamped(prev, next));
      sendWs('avatar:upsert', next);
    },
    [sendWs],
  );

  const handleSummarizeSession = async (snapshotDataUrl: string) => {
    if (isOffline) {
      await handleSubmitJarvisCommand({
        prompt: 'Summarize Blackboard session notes and update memory graph',
        mode: 'sketch',
        imageSnapshot: snapshotDataUrl,
      });
      return;
    }
    setIsJarvisBusy(true);
    setBannerNotice(null);
    try {
      const res = await fetch('/api/jarvis/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: snapshotDataUrl, agentName }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Session summarization failed.');
      }
      if (data.card) {
        setCards((prev) =>
          prev.some((c) => c.id === data.card.id) ? prev : [data.card, ...prev],
        );
        setBannerNotice({
          kind: 'success',
          text: `${agentName} summarized this Blackboard session into "${data.card.title}".`,
        });
      }
    } catch (err) {
      setBannerNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to summarize session.',
      });
    } finally {
      setIsJarvisBusy(false);
    }
  };

  // Signed Permission Gate execution
  const executeSignedGateDecision = async (
    gate: PermissionGate,
    decision: 'approved' | 'modified' | 'rolled_back',
    payloadText: string,
    biometricVerified: boolean,
  ) => {
    if (!deviceKey) {
      setBannerNotice({
        kind: 'error',
        text: 'Enclave key not paired yet. Open Security tab to pair.',
      });
      return;
    }

    setSigningGateId(gate.id);
    setBannerNotice(null);
    try {
      const timestamp = Date.now();
      const nonce = `${deviceKey.deviceId}-${timestamp}-${Math.random().toString(36).slice(2, 8)}`;
      const signed = await signGateDecisionLocally(deviceKey, {
        gateId: gate.id,
        decision,
        payloadText,
        biometricVerified,
        nonce,
        timestamp,
      });

      const res = await fetch(`/api/gates/${encodeURIComponent(gate.id)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: deviceKey.deviceId,
          decision,
          payloadText,
          biometricVerified,
          nonce,
          timestamp,
          signatureBase64: signed.signatureBase64,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gate decision rejected by host.');
      }
      if (data.gate) {
        setGates((prev) => prev.map((g) => (g.id === data.gate.id ? data.gate : g)));
      }
      if (data.missions) {
        setMissions(data.missions);
      }
      if (data.auditEntry) {
        setAuditLog((prev) =>
          prev.some((e) => e.id === data.auditEntry.id) ? prev : [...prev, data.auditEntry],
        );
      }
      setBannerNotice({
        kind: 'success',
        text: `Cryptographically signed (${decision.replace('_', ' ')}) and verified on host workstation.`,
      });
    } catch (err) {
      setBannerNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cryptographic signing failed.',
      });
    } finally {
      setSigningGateId(null);
    }
  };

  const handleRequestGateDecision = (
    gate: PermissionGate,
    decision: 'approved' | 'modified' | 'rolled_back',
    payloadText: string,
  ) => {
    if (gate.requiresBiometric && decision !== 'rolled_back') {
      setBiometricRequest({ gate, decision, payloadText });
      return;
    }
    void executeSignedGateDecision(gate, decision, payloadText, false);
  };

  const handleInspectCadIn3D = (card: GenerativeCadCard) => {
    setActiveCadCard(card);
    setSpatialPreset('cad');
    setActiveTab('spatial');
  };

  const handleSaveDiffAsDoc = (card: GenerativeDiffCard) => {
    const content = card.hunks
      .map((h) => `${h.type === 'add' ? '+' : h.type === 'remove' ? '-' : ' '} ${h.line}`)
      .join('\n');
    handleUpsertDoc({
      id: `doc-diff-${card.id}`,
      title: card.filePath,
      kind: 'code',
      content,
      authorName: agentName,
      updatedAt: Date.now(),
      tags: ['Diff', agentName],
    });
  };

  const handleVerifyLedger = async () => {
    const res = await fetch('/api/audit/verify');
    return res.json();
  };

  // Multi-project & Ticketing API handlers
  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (projectNameInput.trim().length < 2) {
      setProjectError('Enter a project name (at least 2 characters).');
      return;
    }
    setProjectError(null);
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: projectKeyInput.trim(),
          name: projectNameInput.trim(),
          repoRef: projectRepoInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setProjectError(data.error || 'Could not create project.');
        return;
      }
      if (data.project) {
        setProjects((prev) =>
          prev.some((p) => p.id === data.project.id) ? prev : [...prev, data.project],
        );
        setSelectedProjectId(data.project.id);
        setProjectKeyInput('');
        setProjectNameInput('');
        setProjectRepoInput('');
        setNewProjectOpen(false);
        setBannerNotice({
          kind: 'success',
          text: `Created project ${data.project.key} (${data.project.name}).`,
        });
      }
    } catch {
      setProjectError('Unable to reach server to create project.');
    }
  };

  const handleCreateTicket = async (payload: {
    projectId: string;
    title: string;
    description: string;
    kind: TicketKind;
    priority: TicketPriority;
    assignee: string;
    labels: string[];
    branchOrPr?: string;
  }): Promise<WorkItem | null> => {
    try {
      const res = await fetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setBannerNotice({ kind: 'error', text: data.error || 'Failed to create ticket.' });
        return null;
      }
      if (data.ticket) {
        setTickets((prev) => upsertTicket(prev, data.ticket));
        setBannerNotice({
          kind: 'success',
          text: `Opened ticket ${data.ticket.key}: "${data.ticket.title}".`,
        });
        return data.ticket;
      }
      return null;
    } catch {
      setBannerNotice({ kind: 'error', text: 'Failed to create ticket.' });
      return null;
    }
  };

  const handleUpdateTicket = async (
    ticketId: string,
    patch: Partial<Pick<WorkItem, 'status' | 'priority' | 'assignee'>>,
  ) => {
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.ticket) {
        setTickets((prev) => upsertTicket(prev, data.ticket));
        if (activeTicketContext?.id === data.ticket.id) {
          setActiveTicketContext(data.ticket);
        }
      }
    } catch {
      setBannerNotice({ kind: 'error', text: 'Could not update ticket.' });
    }
  };

  const handleAddTicketComment = async (ticketId: string, body: string) => {
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, author: 'You (Operator)', role: 'human' }),
      });
      const data = await res.json();
      if (res.ok && data.ticket) {
        setTickets((prev) => upsertTicket(prev, data.ticket));
      }
    } catch {
      setBannerNotice({ kind: 'error', text: 'Could not post ticket comment.' });
    }
  };

  const handleClearDemoMissions = async () => {
    try {
      const res = await fetch('/api/missions/clear-demo', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        if (Array.isArray(data.missions)) setMissions(data.missions);
        if (Array.isArray(data.feedEvents)) setFeedEvents(data.feedEvents);
        if (Array.isArray(data.tickets)) setTickets(data.tickets);
        if (Array.isArray(data.gates)) setGates(data.gates);
        if (Array.isArray(data.documents)) setDocuments(data.documents);
        if (Array.isArray(data.cards)) setCards(data.cards);
        setBannerNotice({
          kind: 'success',
          text: 'Cleared demo seeds (missions, feed, tickets, gates, cards, docs). Live SoT remains.',
        });
      }
    } catch {
      setBannerNotice({ kind: 'error', text: 'Could not clear demo seeds.' });
    }
  };

  const refreshOfficeChrome = useCallback(async () => {
    try {
      const res = await fetch('/api/office/status');
      const data = await res.json();
      if (!res.ok) return;
      setOfficeChrome({
        liveBadge: data.liveBadge || 'LOCAL | pair for live',
        statusLine: data.statusLine || 'Office soft-fail',
        paired: Boolean(data.paired),
        managerName: data.managerName,
        attention: data.attention,
        tlsDetail: data.tlsDetail,
        workforce: Array.isArray(data.workforce) ? data.workforce : [],
        presence: Array.isArray(data.presence) ? data.presence : [],
        wallPlanningUrl: data.wallPngPaths?.planning || '/api/office/walls/planning.png',
        wallIdeasUrl: data.wallPngPaths?.ideas || '/api/office/walls/ideas.png',
        leviDetail: data.leviDetail,
        focusDetail: data.focusDetail,
        pttDetail: data.pttDetail,
      });
      if (data.telemetry) setTelemetry(data.telemetry);
    } catch {
      // soft-fail — Office may be down
    }
  }, []);

  useEffect(() => {
    void refreshOfficeChrome();
    const id = window.setInterval(() => void refreshOfficeChrome(), 20_000);
    return () => window.clearInterval(id);
  }, [refreshOfficeChrome]);

  const handleOfficeLevi = async (open: boolean) => {
    try {
      const res = await fetch('/api/office/levi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ open }),
      });
      const data = await res.json();
      setOfficeChrome((prev) =>
        prev
          ? { ...prev, leviDetail: data.detail || (open ? 'Levi 1:1' : 'closed') }
          : prev,
      );
      setBannerNotice({
        kind: data.live ? 'success' : 'info',
        text: data.detail || 'Levi local | pair for live',
      });
    } catch {
      setBannerNotice({ kind: 'error', text: 'Office Levi soft-fail.' });
    }
  };

  const handleOfficeFocus = async (armed: boolean) => {
    try {
      const res = await fetch('/api/office/focus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ armed }),
      });
      const data = await res.json();
      setOfficeChrome((prev) =>
        prev ? { ...prev, focusDetail: data.detail || 'Focus' } : prev,
      );
      setBannerNotice({
        kind: data.live ? 'success' : 'info',
        text: data.detail || 'Focus local | pair for live',
      });
    } catch {
      setBannerNotice({ kind: 'error', text: 'Office Focus soft-fail.' });
    }
  };

  const handleOfficePtt = async (armed: boolean) => {
    try {
      const res = await fetch('/api/office/ptt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ armed }),
      });
      const data = await res.json();
      setOfficeChrome((prev) =>
        prev ? { ...prev, pttDetail: data.detail || 'PTT' } : prev,
      );
      setBannerNotice({
        kind: data.live ? 'success' : 'info',
        text: data.detail || 'PTT local | pair for live',
      });
    } catch {
      setBannerNotice({ kind: 'error', text: 'Office PTT soft-fail.' });
    }
  };

  const projectCounts = useMemo(
    () => computeProjectCounts(projects, tickets),
    [projects, tickets],
  );

  const scopedDocs = useMemo(
    () =>
      selectedProjectId === 'all'
        ? documents
        : documents.filter((d) => !d.projectId || d.projectId === selectedProjectId),
    [documents, selectedProjectId],
  );

  const scopedCards = useMemo(
    () =>
      selectedProjectId === 'all'
        ? cards
        : cards.filter((c) => !c.projectId || c.projectId === selectedProjectId),
    [cards, selectedProjectId],
  );

  const scopedGates = useMemo(
    () =>
      selectedProjectId === 'all'
        ? gates
        : gates.filter((g) => !g.projectId || g.projectId === selectedProjectId),
    [gates, selectedProjectId],
  );

  const scopedMissions = useMemo(
    () =>
      selectedProjectId === 'all'
        ? missions
        : missions.filter((m) => !m.projectId || m.projectId === selectedProjectId),
    [missions, selectedProjectId],
  );

  const pendingGateCount = gates.filter((g) => g.status === 'pending').length;
  const runningMissionCount = missions.filter((m) => m.status === 'running').length;
  const queuedOfflineCount = offlineQueue.filter((c) => c.status === 'queued').length;
  const openTicketCount = tickets.filter((t) => t.status !== 'done').length;
  const blockedTicketCount = tickets.filter((t) => t.status === 'blocked').length;
  const signedInEmail = bridgeState.auth?.email || bridgeState.auth?.name || null;
  const effectiveCoreDocked = coreDocked || activeTab === 'board' || activeTab === 'spatial';

  return (
    <div className="min-h-screen flex flex-col hud-canvas-bg text-cyan-50 relative">
      {/* Subtle non-blocking holographic scanline overlay */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-10 hud-scanlines opacity-65"
      />

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#050A0E]/92 backdrop-blur-md border-b border-cyan-500/25 px-3 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Single text element Brand wordmark */}
        <a
          href="#issues"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('issues');
          }}
          className="hud-heading text-lg sm:text-xl font-bold tracking-[0.16em] text-cyan-100 whitespace-nowrap shrink-0"
        >
          Blackboard
        </a>

        {/* Zone 2: 5 clean single-line text nav links */}
        <nav aria-label="Primary workspace navigation" className="flex items-center gap-3.5 sm:gap-7 overflow-x-auto">
          {(
            [
              { id: 'issues', label: 'Issues' },
              { id: 'board', label: 'Board' },
              { id: 'spatial', label: 'Spatial 3D' },
              { id: 'missions', label: 'Missions' },
              { id: 'security', label: 'Security' },
            ] as const
          ).map((nav) => {
            const active = activeTab === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => {
                  if (nav.id === 'spatial') setSpatialPreset('overview');
                  setActiveTab(nav.id);
                }}
                aria-current={active ? 'page' : undefined}
                className={`relative py-4 hud-heading text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-cyan-200' : 'text-cyan-300/60 hover:text-cyan-100'
                }`}
              >
                {nav.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-0.5 bg-cyan-400"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary CTA button */}
        <button
          type="button"
          onClick={() => {
            setJarvisInitialPrompt(
              activeTicketContext
                ? `[${activeTicketContext.key}] ${activeTicketContext.title} — `
                : '',
            );
            setJarvisAttachedSnapshot(null);
            setJarvisModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 transition-colors whitespace-nowrap shrink-0"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{formatAskAgentLabel(agentName)}</span>
          <span className="sm:hidden">{agentName}</span>
        </button>
      </header>

      {/* Requested Persistent Live Background Mission Monitor Bar + Direct Google Auth */}
      <div
        aria-label="Live Background Mission Monitor"
        className="relative z-20 border-b border-cyan-500/20 bg-[#06111A]/90 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-xs text-cyan-200/85"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
            {isOffline ? (
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Wifi className={`w-3.5 h-3.5 ${wsConnected ? 'text-cyan-300' : 'text-cyan-700'}`} />
            )}
            <span>
              {isOffline
                ? 'Mesh Offline · Local Cache'
                : wsConnected
                  ? `WireGuard Mesh · ${telemetry?.hostName ?? 'workstation-atlas'}`
                  : 'Syncing Mesh...'}
            </span>
          </span>

          <span className="text-cyan-800" aria-hidden="true">·</span>

          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-cyan-300/75">
            <Cpu className="w-3.5 h-3.5 text-cyan-400/80" />
            GPU{' '}
            {typeof telemetry?.gpuPercent === 'number'
              ? `${telemetry.gpuPercent}%`
              : telemetry?.gpuBackendLabel || '—'}{' '}
            · RAM {telemetry?.ramUsedGb ?? 0}/{telemetry?.ramTotalGb ?? 0} GB ·{' '}
            {officeChrome?.liveBadge || telemetry?.liveStatus || 'LOCAL'}
          </span>

          <span className="hidden md:inline text-cyan-800" aria-hidden="true">·</span>

          <span className="hidden md:inline font-mono tabular-nums text-[11px] text-cyan-300/75">
            {runningMissionCount} active sub-agents · {avatars.length} avatars in studio
          </span>
        </div>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setGoogleAuthModalOpen(true)}
            className={`inline-flex items-center gap-1.5 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
              signedInEmail
                ? 'text-emerald-300 hover:text-emerald-200'
                : 'text-cyan-300 hover:text-cyan-100 underline underline-offset-4'
            }`}
          >
            {signedInEmail ? (
              <UserCheck className="w-3.5 h-3.5" />
            ) : (
              <LogIn className="w-3.5 h-3.5" />
            )}
            <span>{signedInEmail ? signedInEmail : 'Google Sign-In'}</span>
          </button>

          {pendingGateCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('missions')}
              className="inline-flex items-center gap-1.5 text-amber-300 hover:text-amber-200 font-mono text-[11px] whitespace-nowrap shrink-0"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span className="tabular-nums">{pendingGateCount}</span> approval
              {pendingGateCount === 1 ? '' : 's'} pending
            </button>
          )}

          {queuedOfflineCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('missions')}
              className="text-cyan-300 hover:text-cyan-100 font-mono tabular-nums text-[11px] whitespace-nowrap shrink-0"
            >
              {queuedOfflineCount} queued offline
            </button>
          )}

          <button
            type="button"
            onClick={() => setSimulatedOffline((v) => !v)}
            className="text-cyan-400/75 hover:text-cyan-100 underline underline-offset-4 font-mono text-[11px] whitespace-nowrap shrink-0"
          >
            {isOffline ? 'Reconnect' : 'Go Offline'}
          </button>
        </div>
      </div>

      {/* Feedback / Error Banner */}
      {bannerNotice && (
        <div
          role={bannerNotice.kind === 'error' ? 'alert' : 'status'}
          className={`relative z-20 px-4 sm:px-6 py-2.5 border-b text-xs flex items-center justify-between gap-3 ${
            bannerNotice.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
              : bannerNotice.kind === 'success'
                ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-200'
                : 'bg-cyan-500/10 border-cyan-400/35 text-cyan-100'
          }`}
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{bannerNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerNotice(null)}
            aria-label="Dismiss notification"
            className="p-1 hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Multi-Project Scope Switcher Bar */}
      <div
        aria-label="Project Switcher"
        className="relative z-20 border-b border-cyan-500/20 bg-[#040B11]/90 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs"
      >
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setSelectedProjectId('all')}
            className={`px-2.5 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 border ${
              selectedProjectId === 'all'
                ? 'bg-cyan-500/20 border-cyan-400/45 text-cyan-50'
                : 'border-transparent text-cyan-300/65 hover:text-cyan-100'
            }`}
          >
            All Projects{' '}
            <span className="font-mono tabular-nums text-cyan-300/75">
              ({openTicketCount})
            </span>
          </button>

          {projects.map((proj) => {
            const active = selectedProjectId === proj.id;
            const stats = projectCounts[proj.id] ?? { open: 0, total: 0, blocked: 0 };
            return (
              <button
                key={proj.id}
                type="button"
                onClick={() => setSelectedProjectId(proj.id)}
                className={`px-2.5 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-400/45 text-cyan-50'
                    : 'border-transparent text-cyan-300/65 hover:text-cyan-100'
                }`}
              >
                <span className="font-mono text-cyan-300">{proj.key}</span>{' '}
                <span>{proj.name}</span>{' '}
                <span className="font-mono tabular-nums text-cyan-400/65">({stats.open})</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            setProjectError(null);
            setNewProjectOpen((v) => !v);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-cyan-200 border border-cyan-500/25 hover:border-cyan-400/50 hover:bg-cyan-500/10 transition-colors whitespace-nowrap shrink-0"
        >
          <FolderPlus className="w-3.5 h-3.5 text-cyan-300" />
          New Project
        </button>
      </div>

      {/* Inline New Project Creator */}
      {newProjectOpen && (
        <div className="relative z-20 border-b border-cyan-500/20 bg-[#071521]/95 px-4 sm:px-6 py-3">
          <form
            onSubmit={handleCreateProject}
            className="max-w-[1440px] mx-auto flex flex-wrap items-end gap-3"
          >
            <div className="w-28">
              <label htmlFor="new-proj-key" className="block text-[11px] font-mono text-cyan-300/80 mb-1">
                Key
              </label>
              <input
                id="new-proj-key"
                type="text"
                value={projectKeyInput}
                onChange={(e) => setProjectKeyInput(e.target.value.toUpperCase())}
                placeholder="DRONE"
                maxLength={6}
                className="w-full px-2.5 py-1.5 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
              />
            </div>
            <div className="flex-1 min-w-[180px]">
              <label htmlFor="new-proj-name" className="block text-[11px] font-mono text-cyan-300/80 mb-1">
                Project Name
              </label>
              <input
                id="new-proj-name"
                type="text"
                value={projectNameInput}
                onChange={(e) => setProjectNameInput(e.target.value)}
                placeholder="e.g., Flight Controller"
                className="w-full px-3 py-1.5 bg-[#04090D] border border-cyan-500/30 text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
              />
            </div>
            <div className="flex-1 min-w-[180px]">
              <label htmlFor="new-proj-repo" className="block text-[11px] font-mono text-cyan-300/80 mb-1">
                Repository / Feed Source (optional)
              </label>
              <input
                id="new-proj-repo"
                type="text"
                value={projectRepoInput}
                onChange={(e) => setProjectRepoInput(e.target.value)}
                placeholder="org/flight-controller"
                className="w-full px-3 py-1.5 bg-[#04090D] border border-cyan-500/30 font-mono text-xs text-cyan-50 placeholder:text-cyan-700 focus:outline-none focus:border-cyan-300"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-3.5 py-1.5 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 whitespace-nowrap shrink-0"
              >
                Add Project
              </button>
              <button
                type="button"
                onClick={() => setNewProjectOpen(false)}
                className="px-2.5 py-1.5 text-xs text-cyan-300/75 hover:text-cyan-50"
              >
                Cancel
              </button>
            </div>
            {projectError && (
              <p role="alert" className="w-full text-xs text-rose-400">
                {projectError}
              </p>
            )}
          </form>
        </div>
      )}

      {/* Main Content Container */}
      <main className="relative z-20 flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5 space-y-5">
        <HolographicCoreHud
          agentName={agentName}
          telemetry={telemetry}
          isOffline={isOffline}
          isBusy={isJarvisBusy}
          pendingGateCount={pendingGateCount}
          openTicketCount={openTicketCount}
          blockedTicketCount={blockedTicketCount}
          runningMissionCount={runningMissionCount}
          avatarCount={avatars.length}
          bridgeState={bridgeState}
          docked={effectiveCoreDocked}
          onToggleDock={() => {
            if (activeTab === 'board' || activeTab === 'spatial') {
              setActiveTab('issues');
              setCoreDocked(false);
            } else {
              setCoreDocked((v) => !v);
            }
          }}
          onOpenCommand={() => {
            setJarvisInitialPrompt(
              activeTicketContext
                ? `[${activeTicketContext.key}] ${activeTicketContext.title} — `
                : '',
            );
            setJarvisAttachedSnapshot(null);
            setJarvisModalOpen(true);
          }}
          onOpenGoogleAuth={() => setGoogleAuthModalOpen(true)}
          onJumpToMissions={() => setActiveTab('missions')}
          onJumpToBoard={() => setActiveTab('board')}
          onJumpToSpatial={() => {
            setSpatialPreset('overview');
            setActiveTab('spatial');
          }}
        />
        {activeTab === 'issues' && (
          <TicketsView
            agentName={agentName}
            projects={projects}
            selectedProjectId={selectedProjectId}
            tickets={tickets}
            gates={gates}
            feedEvents={feedEvents}
            onCreateTicket={handleCreateTicket}
            onUpdateTicket={handleUpdateTicket}
            onAddComment={handleAddTicketComment}
            onOpenTicketOnBoard={(ticket) => {
              setActiveTicketContext(ticket);
              setSelectedProjectId(ticket.projectId);
              setActiveTab('board');
            }}
            onDispatchTicketToAgent={(ticket) => {
              setActiveTicketContext(ticket);
              setJarvisAttachedSnapshot(null);
              setJarvisInitialPrompt(
                `[${ticket.key}] ${ticket.title}\nContext: ${ticket.description || 'Analyze and propose next action.'}`,
              );
              setJarvisModalOpen(true);
            }}
            onInspectGate={() => {
              setActiveTab('missions');
            }}
            sseConnected={sseConnected}
            autoTickEnabled={autoTickEnabled}
            pollIntervalMs={pollIntervalMs}
            feedTickCount={feedTickCount}
            lastFeedTickAt={lastFeedTickAt}
            onToggleAutoTick={() => setAutoTickEnabled((v) => !v)}
            onChangePollInterval={(ms) => setPollIntervalMs(ms)}
          />
        )}

        {activeTab === 'board' && (
          <div className="space-y-4">
            {activeTicketContext && (
              <div className="hud-panel-sm px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-mono text-cyan-300/75">Active Ticket:</span>
                  <span className="font-mono tabular-nums font-semibold text-cyan-300">
                    {activeTicketContext.key}
                  </span>
                  <span className="text-cyan-50 font-medium truncate">
                    {activeTicketContext.title}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveTab('issues')}
                    className="text-cyan-300 hover:text-cyan-100 underline underline-offset-4"
                  >
                    Back to Issues
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTicketContext(null)}
                    className="text-cyan-400/70 hover:text-cyan-100"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left 8 Cols: Collaborative Blackboard + Generative UI Deck */}
              <div className="lg:col-span-8 space-y-6">
                <BlackboardCanvas
                  strokes={strokes}
                  backdropUrl={backdropUrl}
                  authorId={SELF_AVATAR_ID}
                  authorName="You (Operator)"
                  onAddStroke={handleAddStroke}
                  onUndoStroke={handleUndoStroke}
                  onClearStrokes={handleClearStrokes}
                  onBackdropChange={handleBackdropChange}
                  onCanvasReady={handleCanvasReady}
                  onSummarizeSession={handleSummarizeSession}
                  onAnalyzeWithJarvis={(snapshot) => {
                    setJarvisAttachedSnapshot(snapshot);
                    setJarvisInitialPrompt(
                      activeTicketContext
                        ? `[${activeTicketContext.key}] Inspect the circled component on the Blackboard and generate a 3D CAD preview or engineering diff.`
                        : 'Inspect the circled component on the Blackboard and generate a 3D CAD preview or engineering diff.',
                    );
                    setJarvisModalOpen(true);
                  }}
                  isBusy={isJarvisBusy}
                />

                <GenerativeCardDeck
                  agentName={agentName}
                  cards={scopedCards}
                  onInspectCadIn3D={handleInspectCadIn3D}
                  onSaveDiffAsDoc={handleSaveDiffAsDoc}
                />
              </div>

              {/* Right 4 Cols: Shared Documents & Collaborator Presence */}
              <div className="lg:col-span-4 space-y-6">
                <SharedDocsPanel
                  agentName={agentName}
                  documents={scopedDocs}
                  authorName="You (Operator)"
                  onUpsertDoc={(doc) =>
                    handleUpsertDoc({
                      ...doc,
                      projectId:
                        selectedProjectId !== 'all' ? selectedProjectId : doc.projectId,
                      ticketKey: activeTicketContext?.key ?? doc.ticketKey,
                    })
                  }
                />

                <section
                  aria-label="Active Studio Avatars"
                  className="hud-panel p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="hud-heading text-base font-bold text-cyan-50">Studio Presence</h2>
                      <p className="text-xs text-cyan-300/70 mt-0.5">
                        3D game-style avatars synced in studio-alpha.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('spatial')}
                      className="px-3 py-1.5 text-xs font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
                    >
                      Enter 3D Studio
                    </button>
                  </div>

                  <div className="divide-y divide-cyan-500/15 border-t border-cyan-500/15">
                    {avatars.map((avatar) => (
                      <div key={avatar.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-2.5 h-2.5 shrink-0"
                            style={{ backgroundColor: avatar.color }}
                          />
                          <div className="truncate">
                            <div className="text-sm font-medium text-cyan-50 truncate">
                              {avatar.isJarvis ? agentName : avatar.name}
                            </div>
                            <div className="text-xs text-cyan-300/70 truncate">
                              {avatar.role} · {avatar.status}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-cyan-400/70 shrink-0">
                          ({avatar.x.toFixed(1)}, {avatar.z.toFixed(1)})
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'spatial' && (
          <SpatialViewfinder3D
            avatars={avatars.map((a) => (a.isJarvis ? { ...a, name: agentName } : a))}
            selfAvatarId={SELF_AVATAR_ID}
            activeCadCard={activeCadCard}
            initialPreset={spatialPreset}
            sourceCanvas={offscreenMirrorRef.current || liveCanvasRef.current}
            onMoveSelfAvatar={handleMoveSelfAvatar}
            onReturnToBoard={() => setActiveTab('board')}
          />
        )}

        {activeTab === 'missions' && (
          <MissionControlView
            agentName={agentName}
            gates={scopedGates}
            missions={scopedMissions}
            telemetry={telemetry}
            offlineQueue={offlineQueue}
            isOffline={isOffline}
            signingGateId={signingGateId}
            officeChrome={officeChrome}
            onToggleOffline={() => setSimulatedOffline((v) => !v)}
            onRequestGateDecision={handleRequestGateDecision}
            onOpenCommandComposer={() => {
              setJarvisInitialPrompt('');
              setJarvisAttachedSnapshot(null);
              setJarvisModalOpen(true);
            }}
            onClearDemoMissions={handleClearDemoMissions}
            onOfficeLevi={handleOfficeLevi}
            onOfficeFocus={handleOfficeFocus}
            onOfficePtt={handleOfficePtt}
          />
        )}

        {activeTab === 'security' && (
          <SecurityAuditView
            agentName={agentName}
            onRenameAgent={handleRenameAgent}
            deviceKey={deviceKey}
            pairingStatus={pairingStatus}
            auditLog={auditLog}
            bridgeState={bridgeState}
            onUpdateBridgeState={setBridgeState}
            onRotateKeypair={pairNewDeviceKey}
            onVerifyLedger={handleVerifyLedger}
            autoTickEnabled={autoTickEnabled}
            pollIntervalMs={pollIntervalMs}
            bridgeStreamMode={bridgeStreamMode}
            bridgeTickCount={bridgeTickCount}
            lastBridgeTickAt={lastBridgeTickAt}
            onToggleAutoTick={() => setAutoTickEnabled((v) => !v)}
            onChangePollInterval={(ms) => setPollIntervalMs(ms)}
          />
        )}
      </main>

      {/* Multimodal Voice / Sketch / Offline Command Modal */}
      <JarvisCommandModal
        open={jarvisModalOpen}
        agentName={agentName}
        isOffline={isOffline}
        isBusy={isJarvisBusy}
        initialPrompt={jarvisInitialPrompt}
        attachedSnapshot={jarvisAttachedSnapshot}
        bridgeSessionId={bridgeState.session?.sessionId ?? null}
        onRenameAgent={handleRenameAgent}
        onClose={() => setJarvisModalOpen(false)}
        onCaptureCanvas={() => {
          const canvas = liveCanvasRef.current || offscreenMirrorRef.current;
          return canvas ? canvas.toDataURL('image/jpeg', 0.85) : '';
        }}
        onSubmitCommand={handleSubmitJarvisCommand}
      />

      {/* One-Click Holographic Google Identity Services Auth Modal */}
      <GoogleAuthModal
        open={googleAuthModalOpen}
        agentName={agentName}
        bridgeState={bridgeState}
        onUpdateBridgeState={setBridgeState}
        onRenameAgent={handleRenameAgent}
        onClose={() => setGoogleAuthModalOpen(false)}
        onOpenSecurityTab={() => setActiveTab('security')}
      />

      {/* Biometric Step-Up Cryptographic Signing Modal */}
      <BiometricStepUpModal
        gate={biometricRequest?.gate ?? null}
        decision={biometricRequest?.decision ?? 'approved'}
        payloadText={biometricRequest?.payloadText ?? ''}
        keyFingerprint={deviceKey?.keyFingerprint ?? 'Pending'}
        onCancel={() => setBiometricRequest(null)}
        onConfirm={async () => {
          if (!biometricRequest) return;
          const req = biometricRequest;
          setBiometricRequest(null);
          await executeSignedGateDecision(req.gate, req.decision, req.payloadText, true);
        }}
      />
    </div>
  );
}
