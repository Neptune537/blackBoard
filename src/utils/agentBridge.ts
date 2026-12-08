export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:8787';
/** Display name for Office manager when bridge has not advertised one yet. */
export const DEFAULT_AGENT_NAME = 'Levi';
/** Product default agent_id for POST /v1/sessions (omit or send "levi"). */
export const DEFAULT_AGENT_ID = 'levi';
/** Poll interval for bridge inbox while a session is active (no SSE on the bridge). */
export const BRIDGE_INBOX_POLL_MS = 1500;
const AGENT_NAME_STORAGE_KEY = 'blackboard:agent-name';
const GOOGLE_CLIENT_ID_STORAGE_KEY = 'blackboard:google-client-id';
const LEGACY_DEFAULT_AGENT_NAMES = new Set(['your agent', 'your agent\'s name']);

export function normalizeAgentName(raw: string | undefined | null): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 32);
  if (!cleaned) return DEFAULT_AGENT_NAME;
  if (LEGACY_DEFAULT_AGENT_NAMES.has(cleaned.toLowerCase())) return DEFAULT_AGENT_NAME;
  return cleaned;
}

export function formatAskAgentLabel(agentName: string | undefined | null): string {
  return `Ask ${normalizeAgentName(agentName)}`;
}

export function loadSavedAgentName(): string {
  try {
    if (typeof window === 'undefined') return DEFAULT_AGENT_NAME;
    return normalizeAgentName(window.localStorage.getItem(AGENT_NAME_STORAGE_KEY));
  } catch {
    return DEFAULT_AGENT_NAME;
  }
}

/** Friendly copy when the local Office/bridge stack is down — no port jargon. */
export function formatBridgeUnreachableMessage(bridgeUrl?: string): string {
  const url = (bridgeUrl || DEFAULT_BRIDGE_URL).trim();
  const isLocal =
    /^(https?:\/\/)?(127\.0\.0\.1|localhost)(:\d+)?/i.test(url) || url === DEFAULT_BRIDGE_URL;
  if (isLocal) {
    return 'Office is not reachable yet. Start the Office launcher on this machine, then tap Sign in with Google.';
  }
  return 'Cannot reach the Office chat bridge from this device. Open the host QR or deep link, or start the Office launcher on the home machine.';
}

export function saveAgentName(name: string): string {
  const normalized = normalizeAgentName(name);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AGENT_NAME_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage unavailability
  }
  return normalized;
}

export function loadSavedGoogleClientId(): string {
  try {
    if (typeof window === 'undefined') return '';
    return (window.localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveGoogleClientId(clientId: string): string {
  const cleaned = clientId.trim();
  try {
    if (typeof window !== 'undefined') {
      if (cleaned) {
        window.localStorage.setItem(GOOGLE_CLIENT_ID_STORAGE_KEY, cleaned);
      } else {
        window.localStorage.removeItem(GOOGLE_CLIENT_ID_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage unavailability
  }
  return cleaned;
}

export interface BridgeAuthResult {
  sessionToken: string;
  email?: string;
  name?: string;
  subject?: string;
  agentName?: string;
  expiresAt?: string | number;
}

export interface BridgeSessionInfo {
  sessionId: string;
  createdAt: number;
  title?: string;
  agentName?: string;
}

export interface BridgeMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
}

export interface BridgeHealthInfo {
  reachable: boolean;
  mode?: 'builtin' | 'external';
  googleClientId?: string;
  firebaseAuthSupported?: boolean;
  firebaseProjectId?: string;
  agentName?: string;
  agentId?: string;
  managerId?: string;
  humanAuth?: string;
  userPairTokenRequired?: boolean;
  officeBindMode?: string;
  officeLiveStatus?: string;
  sseSupported?: boolean;
  operatorClaimed?: boolean;
  envIngestTokenConfigured?: boolean;
  ingestEndpoint?: string;
  probedEndpoint?: string;
  error?: string;
}

export interface BridgeDeepLink {
  /** Bridge base URL from remote QR / deep link (fallback path only). */
  bridgeUrl?: string;
  source: 'blackboard-scheme' | 'https-query' | 'none';
}

/**
 * Parses remote/fallback pair deep links. Never used for local happy path.
 * Supports `blackboard://pair?bridge=…` and `?bridge=` / `?pair_bridge=` query params.
 * Pair tokens are not surfaced to the user — bridge auto-bind owns Office pairing.
 */
export function parseBridgeDeepLink(
  raw: string | { href?: string; search?: string; protocol?: string } | null | undefined,
): BridgeDeepLink {
  if (!raw) return { source: 'none' };

  let href = '';
  let search = '';
  let protocol = '';

  if (typeof raw === 'string') {
    href = raw.trim();
  } else {
    href = (raw.href || '').trim();
    search = (raw.search || '').trim();
    protocol = (raw.protocol || '').trim();
  }

  const tryParams = (params: URLSearchParams, source: BridgeDeepLink['source']): BridgeDeepLink => {
    const bridge =
      params.get('bridge') ||
      params.get('pair_bridge') ||
      params.get('bridge_url') ||
      params.get('bridgeUrl');
    if (!bridge || !bridge.trim()) return { source: 'none' };
    try {
      return { bridgeUrl: normalizeBridgeUrl(bridge), source };
    } catch {
      return { source: 'none' };
    }
  };

  if (href.toLowerCase().startsWith('blackboard:')) {
    try {
      const asHttp = href.replace(/^blackboard:/i, 'https:');
      const url = new URL(asHttp);
      return tryParams(url.searchParams, 'blackboard-scheme');
    } catch {
      const q = href.indexOf('?');
      if (q >= 0) {
        return tryParams(new URLSearchParams(href.slice(q + 1)), 'blackboard-scheme');
      }
      return { source: 'none' };
    }
  }

  if (protocol === 'blackboard:' || href.includes('://pair')) {
    try {
      const url = new URL(href.replace(/^blackboard:/i, 'https:'));
      return tryParams(url.searchParams, 'blackboard-scheme');
    } catch {
      // fall through
    }
  }

  const query = search || (href.includes('?') ? href.slice(href.indexOf('?')) : '');
  if (query) {
    const fromQuery = tryParams(new URLSearchParams(query.startsWith('?') ? query : `?${query}`), 'https-query');
    if (fromQuery.bridgeUrl) return fromQuery;
  }

  if (href.startsWith('http://') || href.startsWith('https://')) {
    try {
      const url = new URL(href);
      return tryParams(url.searchParams, 'https-query');
    } catch {
      return { source: 'none' };
    }
  }

  return { source: 'none' };
}

/**
 * Validates and normalizes a studio_website_agent_bridge base URL.
 * Only permits http: and https: protocols and strips trailing slashes.
 */
export function normalizeBridgeUrl(rawUrl: string | undefined | null): string {
  const candidate = (rawUrl || DEFAULT_BRIDGE_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Bridge URL must be a valid http:// or https:// address.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Bridge URL must use http:// or https:// protocol.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Extracts session_token and optional user metadata returned by POST /v1/auth/google.
 */
export function extractAuthSession(raw: unknown): BridgeAuthResult {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Bridge auth response was empty or invalid.');
  }
  const root = raw as Record<string, unknown>;
  const obj =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const token =
    typeof obj.session_token === 'string'
      ? obj.session_token
      : typeof obj.sessionToken === 'string'
        ? obj.sessionToken
        : typeof obj.access_token === 'string'
          ? obj.access_token
          : typeof obj.token === 'string'
            ? obj.token
            : '';

  if (!token.trim()) {
    throw new Error('Bridge did not return a session_token.');
  }

  const user = (obj.user && typeof obj.user === 'object'
    ? (obj.user as Record<string, unknown>)
    : obj) as Record<string, unknown>;

  const rawAgent = obj.agent_name ?? obj.agentName;

  return {
    sessionToken: token.trim(),
    email: typeof user.email === 'string' ? user.email : undefined,
    name: typeof user.name === 'string' ? user.name : undefined,
    subject: typeof user.sub === 'string' ? user.sub : undefined,
    agentName: typeof rawAgent === 'string' && rawAgent.trim() ? rawAgent.trim() : undefined,
    expiresAt:
      typeof obj.expires_at === 'string' || typeof obj.expires_at === 'number'
        ? obj.expires_at
        : undefined,
  };
}

/**
 * Extracts the session identifier returned by POST /v1/sessions.
 */
export function extractCreatedSession(raw: unknown): BridgeSessionInfo {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Bridge session response was empty or invalid.');
  }
  const root = raw as Record<string, unknown>;
  const unwrapped =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const nested =
    unwrapped.session && typeof unwrapped.session === 'object'
      ? (unwrapped.session as Record<string, unknown>)
      : unwrapped;

  const sessionId =
    typeof nested.session_id === 'string'
      ? nested.session_id
      : typeof nested.sessionId === 'string'
        ? nested.sessionId
        : typeof nested.id === 'string'
          ? nested.id
          : '';

  if (!sessionId.trim()) {
    throw new Error('Bridge did not return a session id.');
  }

  const rawAgent = nested.agent_name ?? nested.agentName;

  return {
    sessionId: sessionId.trim(),
    createdAt: Date.now(),
    title: typeof nested.title === 'string' ? nested.title : undefined,
    agentName: typeof rawAgent === 'string' && rawAgent.trim() ? rawAgent.trim() : undefined,
  };
}

/**
 * Normalizes and deduplicates message lists returned by the bridge session endpoints.
 */
export function normalizeBridgeMessages(raw: unknown): BridgeMessage[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Array.isArray((raw as Record<string, unknown>).messages)
        ? ((raw as Record<string, unknown>).messages as unknown[])
        : Array.isArray((raw as Record<string, unknown>).items)
          ? ((raw as Record<string, unknown>).items as unknown[])
          : (raw as Record<string, unknown>).message
            ? [(raw as Record<string, unknown>).message]
            : (raw as Record<string, unknown>).reply ||
                (raw as Record<string, unknown>).content ||
                (raw as Record<string, unknown>).text
              ? [raw]
              : []
      : [];

  const seen = new Set<string>();
  const out: BridgeMessage[] = [];

  list.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const content =
      typeof rec.content === 'string'
        ? rec.content
        : typeof rec.text === 'string'
          ? rec.text
          : typeof rec.reply === 'string'
            ? rec.reply
            : typeof rec.body === 'string'
              ? rec.body
              : '';
    if (!content.trim()) return;

    const rawRole = String(rec.role ?? rec.sender ?? 'assistant').toLowerCase();
    const role: BridgeMessage['role'] =
      rawRole === 'user' || rawRole === 'human'
        ? 'user'
        : rawRole === 'system'
          ? 'system'
          : 'assistant';

    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id
        : typeof rec.message_id === 'string' && rec.message_id.trim()
          ? rec.message_id
          : `bridge-msg-${idx}-${content.slice(0, 12)}`;

    if (seen.has(id)) return;
    seen.add(id);

    const tsRaw = rec.created_at ?? rec.createdAt ?? rec.timestamp;
    const createdAt =
      typeof tsRaw === 'number'
        ? tsRaw
        : typeof tsRaw === 'string' && !Number.isNaN(Date.parse(tsRaw))
          ? Date.parse(tsRaw)
          : Date.now();

    out.push({ id, role, content: content.trim(), createdAt });
  });

  return out;
}

export interface AgentTurnIngestInput {
  sessionId?: string;
  source?: string;
  agentName?: string;
  role?: 'user' | 'assistant' | 'system';
  content: string;
  projectKey?: string;
  ticketKey?: string;
  mission?: {
    id?: string;
    name?: string;
    task?: string;
    status?: 'running' | 'awaiting_gate' | 'completed' | 'queued';
    progress?: number;
    etaSeconds?: number;
    gpuPercent?: number;
    vramGb?: number;
    hostNode?: string;
  };
  telemetry?: {
    hostName?: string;
    cpuPercent?: number;
    ramUsedGb?: number;
    ramTotalGb?: number;
    gpuPercent?: number;
    vramUsedGb?: number;
    vramTotalGb?: number;
  };
}

export interface AgentBridgeClient {
  baseUrl: string;
  checkHealth: () => Promise<BridgeHealthInfo>;
  exchangeGoogleIdToken: (idToken: string) => Promise<BridgeAuthResult>;
  exchangeFirebaseIdToken: (idToken: string) => Promise<BridgeAuthResult>;
  claimOperatorPasscode: (passcode: string) => Promise<BridgeAuthResult>;
  exchangeOperatorToken: (passcode: string) => Promise<BridgeAuthResult>;
  createSession: (
    sessionToken: string,
    metadata?: { title?: string; workspace?: string; agentId?: string },
  ) => Promise<BridgeSessionInfo>;
  sendMessage: (
    sessionToken: string,
    sessionId: string,
    content: string,
  ) => Promise<BridgeMessage[]>;
  listMessages: (sessionToken: string, sessionId: string) => Promise<BridgeMessage[]>;
  issueStreamTicket: (sessionToken: string, sessionId: string) => Promise<string | null>;
  ingestAgentTurn: (sessionToken: string, payload: AgentTurnIngestInput) => Promise<unknown>;
}

export interface BridgeFeedCardInput {
  id: string;
  type: 'agent';
  title: string;
  summary: string;
  role: BridgeMessage['role'];
  content: string;
  agentName?: string;
  source: 'bridge';
  bridgeMessageId: string;
  createdAt: number;
}

/**
 * Maps a bridge inbox message into a generative feed card payload.
 * Used by App to append Office Live turns without touching the Gemini Jarvis path.
 */
export function bridgeMessageToFeedCard(
  message: BridgeMessage,
  agentName?: string,
): BridgeFeedCardInput {
  const displayAgent = normalizeAgentName(agentName);
  const preview =
    message.content.length > 140 ? `${message.content.slice(0, 137)}…` : message.content;
  return {
    id: `agent-card-${message.id}`,
    type: 'agent',
    title:
      message.role === 'assistant'
        ? `${displayAgent} reply`
        : message.role === 'user'
          ? 'Operator → Office Live'
          : 'Bridge system note',
    summary: preview,
    role: message.role,
    content: message.content,
    agentName: displayAgent,
    source: 'bridge',
    bridgeMessageId: message.id,
    createdAt: message.createdAt || Date.now(),
  };
}

/** Returns messages whose ids are not yet present in `seenIds` (mutates the set when `mark` is true). */
export function diffNewBridgeMessages(
  messages: BridgeMessage[],
  seenIds: Set<string>,
  mark = true,
): BridgeMessage[] {
  const fresh: BridgeMessage[] = [];
  for (const msg of messages) {
    if (!msg?.id || seenIds.has(msg.id)) continue;
    if (mark) seenIds.add(msg.id);
    fresh.push(msg);
  }
  return fresh;
}

/**
 * Creates a typed client for studio_website_agent_bridge following the exact contract:
 * 1. GIS id_token -> POST /v1/auth/google { id_token } -> session_token (in-memory only)
 * 2. POST /v1/sessions with Authorization: Bearer <session_token>
 * 3. POST /v1/sessions/:id/messages & GET /v1/sessions/:id/messages with Authorization: Bearer <session_token>
 */
export function createAgentBridgeClient(
  rawBaseUrl: string | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): AgentBridgeClient {
  const baseUrl = normalizeBridgeUrl(rawBaseUrl);

  async function parseJsonOrError(res: Response): Promise<unknown> {
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }
    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === 'object'
          ? String(
              (parsed as Record<string, unknown>).error ??
                (parsed as Record<string, unknown>).message ??
                `Bridge request failed (${res.status})`,
            )
          : `Bridge request failed (${res.status})`;
      throw new Error(errMsg);
    }
    return parsed;
  }

  return {
    baseUrl,

    async checkHealth(): Promise<BridgeHealthInfo> {
      const probeEndpoints = [
        '/v1/auth/google/config',
        '/v1/auth/config',
        '/v1/config',
        '/health',
        '/healthz',
      ];
      let reachable = false;
      let mode: 'builtin' | 'external' | undefined;
      let googleClientId: string | undefined;
      let firebaseAuthSupported: boolean | undefined;
      let firebaseProjectId: string | undefined;
      let agentName: string | undefined;
      let agentId: string | undefined;
      let managerId: string | undefined;
      let humanAuth: string | undefined;
      let userPairTokenRequired: boolean | undefined;
      let officeBindMode: string | undefined;
      let officeLiveStatus: string | undefined;
      let sseSupported: boolean | undefined;
      let operatorClaimed: boolean | undefined;
      let envIngestTokenConfigured: boolean | undefined;
      let ingestEndpoint: string | undefined;
      let probedEndpoint: string | undefined;

      for (const path of probeEndpoints) {
        try {
          const res = await fetchImpl(`${baseUrl}${path}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
          });
          if (res.status < 500) {
            reachable = true;
            if (!probedEndpoint) probedEndpoint = path;
          }
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
            if (data) {
              if (data.mode === 'builtin') mode = 'builtin';
              const cid = data.google_client_id ?? data.googleClientId ?? data.client_id;
              if (typeof cid === 'string' && cid.trim()) {
                googleClientId = cid.trim();
              }
              if (typeof data.firebase_auth_supported === 'boolean') {
                firebaseAuthSupported = data.firebase_auth_supported;
              }
              if (typeof data.firebase_project_id === 'string' && data.firebase_project_id.trim()) {
                firebaseProjectId = data.firebase_project_id.trim();
              }
              const an = data.agent_name ?? data.agentName ?? data.manager_name;
              if (typeof an === 'string' && an.trim()) {
                agentName = an.trim();
              }
              const aid = data.default_agent_id ?? data.agent_id ?? data.agentId;
              if (typeof aid === 'string' && aid.trim()) {
                agentId = aid.trim();
              }
              const mid = data.manager_id ?? data.managerId;
              if (typeof mid === 'string' && mid.trim()) {
                managerId = mid.trim();
              }
              if (typeof data.human_auth === 'string' && data.human_auth.trim()) {
                humanAuth = data.human_auth.trim();
              }
              if (typeof data.user_pair_token_required === 'boolean') {
                userPairTokenRequired = data.user_pair_token_required;
              }
              if (typeof data.office_bind_mode === 'string' && data.office_bind_mode.trim()) {
                officeBindMode = data.office_bind_mode.trim();
              }
              const ol = data.office_live ?? data.status;
              if (typeof ol === 'string' && ol.trim()) {
                officeLiveStatus = ol.trim();
              }
              if (typeof data.sse_supported === 'boolean') {
                sseSupported = data.sse_supported;
              }
              if (typeof data.operator_claimed === 'boolean') {
                operatorClaimed = data.operator_claimed;
              }
              if (typeof data.env_ingest_token_configured === 'boolean') {
                envIngestTokenConfigured = data.env_ingest_token_configured;
              }
              if (typeof data.ingest_endpoint === 'string' && data.ingest_endpoint.trim()) {
                ingestEndpoint = data.ingest_endpoint.trim();
              }
            }
          }
          if (reachable && (googleClientId || mode === 'builtin' || agentName)) break;
        } catch {
          // Try next probe endpoint
        }
      }

      if (!reachable) {
        return {
          reachable: false,
          error: formatBridgeUnreachableMessage(baseUrl),
        };
      }

      return {
        reachable: true,
        mode: mode ?? 'external',
        googleClientId,
        firebaseAuthSupported,
        firebaseProjectId,
        agentName: agentName || DEFAULT_AGENT_NAME,
        agentId: agentId || DEFAULT_AGENT_ID,
        managerId: managerId || DEFAULT_AGENT_ID,
        humanAuth: humanAuth || 'google_gis',
        userPairTokenRequired: userPairTokenRequired ?? false,
        officeBindMode,
        officeLiveStatus,
        sseSupported,
        operatorClaimed,
        envIngestTokenConfigured,
        ingestEndpoint,
        probedEndpoint,
      };
    },

    async exchangeGoogleIdToken(idToken: string): Promise<BridgeAuthResult> {
      if (!idToken || idToken.trim().length < 10) {
        throw new Error('A valid Google ID token from GIS is required.');
      }
      const res = await fetchImpl(`${baseUrl}/v1/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id_token: idToken.trim() }),
      });
      const data = await parseJsonOrError(res);
      return extractAuthSession(data);
    },

    async exchangeFirebaseIdToken(idToken: string): Promise<BridgeAuthResult> {
      if (!idToken || idToken.trim().length < 10) {
        throw new Error('A valid Firebase ID token is required.');
      }
      const res = await fetchImpl(`${baseUrl}/v1/auth/firebase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id_token: idToken.trim() }),
      });
      const data = await parseJsonOrError(res);
      return extractAuthSession(data);
    },

    async claimOperatorPasscode(passcode: string): Promise<BridgeAuthResult> {
      if (!passcode || passcode.trim().length < 8) {
        throw new Error('Choose an operator ingest passcode of at least 8 characters.');
      }
      const res = await fetchImpl(`${baseUrl}/v1/auth/claim-operator`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ passcode: passcode.trim() }),
      });
      const data = await parseJsonOrError(res);
      return extractAuthSession(data);
    },

    async exchangeOperatorToken(passcode: string): Promise<BridgeAuthResult> {
      if (!passcode || passcode.trim().length < 4) {
        throw new Error('Enter your operator passcode or AGENT_INGEST_TOKEN.');
      }
      const res = await fetchImpl(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ passcode: passcode.trim() }),
      });
      const data = await parseJsonOrError(res);
      return extractAuthSession(data);
    },

    async createSession(
      sessionToken: string,
      metadata?: { title?: string; workspace?: string; agentId?: string },
    ): Promise<BridgeSessionInfo> {
      if (!sessionToken.trim()) {
        throw new Error('Sign in first to obtain a bridge session token.');
      }
      const agentId = (metadata?.agentId || DEFAULT_AGENT_ID).trim() || DEFAULT_AGENT_ID;
      const res = await fetchImpl(`${baseUrl}/v1/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          title: metadata?.title ?? 'Blackboard Workspace Session',
          workspace: metadata?.workspace ?? 'blackboard',
          // Default Office manager; bridge also defaults to levi when omitted.
          agent_id: agentId,
        }),
      });
      const data = await parseJsonOrError(res);
      const session = extractCreatedSession(data);
      return {
        ...session,
        agentName: session.agentName || DEFAULT_AGENT_NAME,
      };
    },

    async sendMessage(
      sessionToken: string,
      sessionId: string,
      content: string,
    ): Promise<BridgeMessage[]> {
      if (!sessionToken.trim() || !sessionId.trim()) {
        throw new Error('Active bridge session required before sending messages.');
      }
      if (!content.trim()) {
        throw new Error('Message content cannot be empty.');
      }
      const res = await fetchImpl(
        `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({
            content: content.trim(),
            text: content.trim(),
          }),
        },
      );
      const data = await parseJsonOrError(res);
      return normalizeBridgeMessages(data);
    },

    async listMessages(sessionToken: string, sessionId: string): Promise<BridgeMessage[]> {
      if (!sessionToken.trim() || !sessionId.trim()) {
        return [];
      }
      const res = await fetchImpl(
        `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
        },
      );
      const data = await parseJsonOrError(res);
      return normalizeBridgeMessages(data);
    },

    async issueStreamTicket(sessionToken: string, sessionId: string): Promise<string | null> {
      if (!sessionToken.trim() || !sessionId.trim()) return null;
      try {
        const res = await fetchImpl(
          `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/stream-ticket`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${sessionToken}`,
            },
          },
        );
        if (!res.ok) return null;
        const data = (await res.json().catch(() => null)) as { ticket?: string } | null;
        return typeof data?.ticket === 'string' && data.ticket.trim() ? data.ticket.trim() : null;
      } catch {
        return null;
      }
    },

    async ingestAgentTurn(sessionToken: string, payload: AgentTurnIngestInput): Promise<unknown> {
      if (!sessionToken.trim()) {
        throw new Error('Active Bearer session token or AGENT_INGEST_TOKEN required.');
      }
      const res = await fetchImpl(`${baseUrl}/v1/ingest/turn`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          session_id: payload.sessionId,
          source: payload.source ?? 'cursor-agent',
          agent_name: payload.agentName,
          role: payload.role ?? 'assistant',
          content: payload.content,
          project_key: payload.projectKey,
          ticket_key: payload.ticketKey,
          mission: payload.mission
            ? {
                id: payload.mission.id,
                name: payload.mission.name,
                task: payload.mission.task,
                status: payload.mission.status,
                progress: payload.mission.progress,
                eta_seconds: payload.mission.etaSeconds,
                gpu_percent: payload.mission.gpuPercent,
                vram_gb: payload.mission.vramGb,
                host_node: payload.mission.hostNode,
              }
            : undefined,
          telemetry: payload.telemetry
            ? {
                host_name: payload.telemetry.hostName,
                cpu_percent: payload.telemetry.cpuPercent,
                ram_used_gb: payload.telemetry.ramUsedGb,
                ram_total_gb: payload.telemetry.ramTotalGb,
                gpu_percent: payload.telemetry.gpuPercent,
                vram_used_gb: payload.telemetry.vramUsedGb,
                vram_total_gb: payload.telemetry.vramTotalGb,
              }
            : undefined,
        }),
      });
      return parseJsonOrError(res);
    },
  };
}
