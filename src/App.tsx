import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Cpu, ShieldAlert, Sparkles, Wifi, WifiOff, X } from 'lucide-react';
import type { ActiveBridgeState } from './components/AgentBridgePanel';
import { BlackboardCanvas } from './components/BlackboardCanvas';
import { BiometricStepUpModal } from './components/BiometricStepUpModal';
import { GenerativeCardDeck } from './components/GenerativeCardDeck';
import { JarvisCommandModal } from './components/JarvisCommandModal';
import { MissionControlView } from './components/MissionControlView';
import { SecurityAuditView } from './components/SecurityAuditView';
import { SharedDocsPanel } from './components/SharedDocsPanel';
import { SpatialViewfinder3D } from './components/SpatialViewfinder3D';
import {
  bridgeMessageToFeedCard,
  createAgentBridgeClient,
  DEFAULT_BRIDGE_URL,
  diffNewBridgeMessages,
  formatAskAgentLabel,
  loadSavedAgentName,
  saveAgentName,
} from './utils/agentBridge';
import type {
  AppTab,
  AuditLogEntry,
  AvatarUser,
  GenerativeAgentMessageCard,
  GenerativeCadCard,
  GenerativeCard,
  GenerativeDiffCard,
  HostTelemetry,
  PermissionGate,
  QueuedOfflineCommand,
  SharedDocument,
  SketchStroke,
  SubAgentMission,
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
  const [activeTab, setActiveTab] = useState<AppTab>('board');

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

  // Customizable personal agent name (persisted locally; defaults to "Your Agent")
  const [agentName, setAgentName] = useState<string>(() => loadSavedAgentName());
  const handleRenameAgent = useCallback((nextName: string) => {
    const saved = saveAgentName(nextName);
    setAgentName(saved);
  }, []);

  // Office Live studio_website_agent_bridge state (session_token kept strictly in React memory)
  const [bridgeState, setBridgeState] = useState<ActiveBridgeState>({
    bridgeUrl:
      (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.trim() || DEFAULT_BRIDGE_URL,
    auth: null,
    session: null,
    messages: [],
  });

  // Interactive modals & notices
  const [jarvisModalOpen, setJarvisModalOpen] = useState(false);
  const [jarvisInitialPrompt, setJarvisInitialPrompt] = useState('');
  const [jarvisAttachedSnapshot, setJarvisAttachedSnapshot] = useState<string | null>(null);
  const [isJarvisBusy, setIsJarvisBusy] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);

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
  /** Bridge message ids already mirrored into the generative feed (session-scoped). */
  const mirroredBridgeMsgIdsRef = useRef<Set<string>>(new Set());
  const agentNameRef = useRef(agentName);
  useEffect(() => {
    agentNameRef.current = agentName;
  }, [agentName]);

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
            case 'agent:message': {
              // Optional non-bridge agent turns POSTed to /api/agent/message
              const payload = msg.payload as {
                card?: GenerativeAgentMessageCard;
                message?: { id?: string; role?: string; content?: string; createdAt?: number };
                agentName?: string;
              };
              if (payload?.card && typeof payload.card.id === 'string') {
                setCards((prev) =>
                  prev.some((c) => c.id === payload.card!.id)
                    ? prev
                    : [payload.card!, ...prev],
                );
              } else if (payload?.message?.content) {
                const roleRaw = String(payload.message.role || 'assistant').toLowerCase();
                const role: GenerativeAgentMessageCard['role'] =
                  roleRaw === 'user' || roleRaw === 'system' ? roleRaw : 'assistant';
                const card: GenerativeAgentMessageCard = {
                  id: `agent-ws-${payload.message.id || Date.now()}`,
                  type: 'agent',
                  title:
                    role === 'assistant'
                      ? `${payload.agentName || agentNameRef.current} reply`
                      : role === 'user'
                        ? 'Operator message'
                        : 'Agent system note',
                  summary: String(payload.message.content).slice(0, 140),
                  role,
                  content: String(payload.message.content),
                  agentName: payload.agentName || agentNameRef.current,
                  source: 'ws',
                  createdAt: Number(payload.message.createdAt) || Date.now(),
                };
                setCards((prev) =>
                  prev.some((c) => c.id === card.id) ? prev : [card, ...prev],
                );
              }
              break;
            }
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

  // Track whether we have bootstrapped (seeded) existing inbox ids for the active session
  const bridgeFeedBootstrappedRef = useRef(false);

  // Reset mirrored bridge ids when the Office Live session changes or disconnects
  useEffect(() => {
    mirroredBridgeMsgIdsRef.current = new Set();
    bridgeFeedBootstrappedRef.current = false;
  }, [bridgeState.session?.sessionId, bridgeState.auth?.sessionToken]);

  // Mirror *new* bridge inbox turns into the generative card feed (does not touch Gemini Jarvis).
  // First snapshot after session open only seeds ids so history does not flood the card deck.
  useEffect(() => {
    if (!bridgeState.session) return;

    if (!bridgeFeedBootstrappedRef.current) {
      for (const msg of bridgeState.messages) {
        if (msg?.id) mirroredBridgeMsgIdsRef.current.add(msg.id);
      }
      bridgeFeedBootstrappedRef.current = true;
      return;
    }

    const fresh = diffNewBridgeMessages(
      bridgeState.messages,
      mirroredBridgeMsgIdsRef.current,
      true,
    );
    if (fresh.length === 0) return;

    const feedCards: GenerativeAgentMessageCard[] = fresh
      .filter((m) => m.role === 'assistant' || m.role === 'user')
      .map((m) => bridgeMessageToFeedCard(m, agentName));

    if (feedCards.length === 0) return;

    setCards((prev) => {
      const existing = new Set(prev.map((c) => c.id));
      const toAdd = feedCards.filter((c) => !existing.has(c.id));
      if (toAdd.length === 0) return prev;
      return [...toAdd.reverse(), ...prev];
    });
  }, [bridgeState.messages, bridgeState.session, agentName]);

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

  const pendingGateCount = gates.filter((g) => g.status === 'pending').length;
  const runningMissionCount = missions.filter((m) => m.status === 'running').length;
  const queuedOfflineCount = offlineQueue.filter((c) => c.status === 'queued').length;

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0F17] text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#0B0F17]/95 border-b border-slate-800/90 px-3 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Single text element Brand wordmark */}
        <a
          href="#board"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('board');
          }}
          className="font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          Blackboard
        </a>

        {/* Zone 2: 4 clean single-line text nav links */}
        <nav aria-label="Primary workspace navigation" className="flex items-center gap-3.5 sm:gap-7 overflow-x-auto">
          {(
            [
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
                className={`relative py-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {nav.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-500"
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
            setJarvisInitialPrompt('');
            setJarvisAttachedSnapshot(null);
            setJarvisModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{formatAskAgentLabel(agentName)}</span>
          <span className="sm:hidden">{agentName}</span>
        </button>
      </header>

      {/* Requested Persistent Live Background Mission Monitor Bar */}
      <div
        aria-label="Live Background Mission Monitor"
        className="border-b border-slate-800/80 bg-[#101622] px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-xs text-slate-300"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium">
            {isOffline ? (
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Wifi className={`w-3.5 h-3.5 ${wsConnected ? 'text-emerald-400' : 'text-slate-400'}`} />
            )}
            <span>
              {isOffline
                ? 'Mesh Offline · Local Cache'
                : wsConnected
                  ? `WireGuard Mesh · ${telemetry?.hostName ?? 'workstation-atlas'}`
                  : 'Syncing Mesh...'}
            </span>
          </span>

          <span className="text-slate-600" aria-hidden="true">·</span>

          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-slate-400">
            <Cpu className="w-3.5 h-3.5 text-slate-400" />
            GPU {telemetry?.gpuPercent ?? 0}% · RAM {telemetry?.ramUsedGb ?? 0}/{telemetry?.ramTotalGb ?? 0} GB
          </span>

          <span className="hidden md:inline text-slate-600" aria-hidden="true">·</span>

          <span className="hidden md:inline font-mono tabular-nums text-slate-400">
            {runningMissionCount} active sub-agents · {avatars.length} avatars in studio
          </span>
        </div>

        <div className="flex items-center gap-4">
          {pendingGateCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('missions')}
              className="inline-flex items-center gap-1.5 text-amber-300 hover:text-amber-200 font-medium whitespace-nowrap shrink-0"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">{pendingGateCount}</span> approval
              {pendingGateCount === 1 ? '' : 's'} pending
            </button>
          )}

          {queuedOfflineCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('missions')}
              className="text-blue-300 hover:text-blue-200 font-mono tabular-nums whitespace-nowrap shrink-0"
            >
              {queuedOfflineCount} queued offline
            </button>
          )}

          <button
            type="button"
            onClick={() => setSimulatedOffline((v) => !v)}
            className="text-slate-400 hover:text-slate-100 underline underline-offset-4 whitespace-nowrap shrink-0"
          >
            {isOffline ? 'Reconnect' : 'Go Offline'}
          </button>
        </div>
      </div>

      {/* Feedback / Error Banner */}
      {bannerNotice && (
        <div
          role={bannerNotice.kind === 'error' ? 'alert' : 'status'}
          className={`px-4 sm:px-6 py-2.5 border-b text-xs flex items-center justify-between gap-3 ${
            bannerNotice.kind === 'error'
              ? 'bg-red-500/10 border-red-500/30 text-red-200'
              : bannerNotice.kind === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-blue-500/10 border-blue-500/30 text-blue-200'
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
            className="p-1 rounded hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5">
        {activeTab === 'board' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left 8 Cols: Collaborative Blackboard + Jarvis Generative UI Deck */}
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
                    'Inspect the circled component on the Blackboard and generate a 3D CAD preview or engineering diff.',
                  );
                  setJarvisModalOpen(true);
                }}
                isBusy={isJarvisBusy}
              />

              <GenerativeCardDeck
                agentName={agentName}
                cards={cards}
                onInspectCadIn3D={handleInspectCadIn3D}
                onSaveDiffAsDoc={handleSaveDiffAsDoc}
              />
            </div>

            {/* Right 4 Cols: Shared Documents & Collaborator Presence */}
            <div className="lg:col-span-4 space-y-6">
              <SharedDocsPanel
                agentName={agentName}
                documents={documents}
                authorName="You (Operator)"
                onUpsertDoc={handleUpsertDoc}
              />

              <section
                aria-label="Active Studio Avatars"
                className="bg-[#141B29] border border-slate-800/90 rounded-xl p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-100">Studio Presence</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      3D game-style avatars synced in studio-alpha.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('spatial')}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    Enter 3D Studio
                  </button>
                </div>

                <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
                  {avatars.map((avatar) => (
                    <div key={avatar.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: avatar.color }}
                        />
                        <div className="truncate">
                          <div className="text-sm font-medium text-slate-100 truncate">
                            {avatar.isJarvis ? agentName : avatar.name}
                          </div>
                          <div className="text-xs text-slate-400 truncate">
                            {avatar.role} · {avatar.status}
                          </div>
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                        ({avatar.x.toFixed(1)}, {avatar.z.toFixed(1)})
                      </span>
                    </div>
                  ))}
                </div>
              </section>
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
            gates={gates}
            missions={missions}
            telemetry={telemetry}
            offlineQueue={offlineQueue}
            isOffline={isOffline}
            signingGateId={signingGateId}
            onToggleOffline={() => setSimulatedOffline((v) => !v)}
            onRequestGateDecision={handleRequestGateDecision}
            onOpenCommandComposer={() => {
              setJarvisInitialPrompt('');
              setJarvisAttachedSnapshot(null);
              setJarvisModalOpen(true);
            }}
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
