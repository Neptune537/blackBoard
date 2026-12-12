import crypto from 'node:crypto';

export interface OperatorCredentialHash {
  salt: string;
  hash: string;
  claimedAt: number;
}

export interface SignedSessionClaims {
  sub: string;
  email: string;
  name: string;
  authMethod: 'google' | 'operator';
  iat: number;
  exp: number;
}

export interface StoredBridgeMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  created_at: number;
  source?: string;
  agent_name?: string;
  ticket_key?: string;
}

export interface StoredBridgeSession {
  session_id: string;
  title: string;
  workspace: string;
  ownerSub: string;
  ownerEmail: string;
  agent_name?: string;
  created_at: number;
  updated_at: number;
  messages: StoredBridgeMessage[];
}

export interface StreamTicketRecord {
  ticket: string;
  sessionId: string;
  ownerSub: string;
  expiresAt: number;
}

/**
 * Hashes an operator passcode/ingest secret with scrypt + random 16-byte salt.
 */
export function hashOperatorSecret(secret: string): OperatorCredentialHash {
  const cleaned = secret.trim();
  if (cleaned.length < 8) {
    throw new Error('Operator token/passcode must be at least 8 characters.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(cleaned, salt, 32).toString('hex');
  return { salt, hash: derived, claimedAt: Date.now() };
}

/**
 * Constant-time verification of a candidate secret against an scrypt hash record.
 */
export function verifyOperatorSecret(
  candidate: string,
  record: OperatorCredentialHash | null | undefined,
): boolean {
  if (!record || typeof candidate !== 'string' || !candidate.trim()) return false;
  try {
    const derived = crypto.scryptSync(candidate.trim(), record.salt, 32);
    const expected = Buffer.from(record.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Constant-time comparison for env-configured static tokens (e.g. AGENT_INGEST_TOKEN).
 */
export function verifyEnvToken(candidate: string, envToken: string | undefined): boolean {
  if (!envToken || !envToken.trim() || !candidate.trim()) return false;
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(envToken.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Signs an HMAC-SHA256 compact Bearer session token (base64url payload + signature).
 */
export function signBridgeSessionToken(
  claims: Omit<SignedSessionClaims, 'iat' | 'exp'>,
  signingKey: Buffer,
  ttlSeconds = 60 * 60 * 12,
): { token: string; expiresAt: number } {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ttlSeconds;
  const fullClaims: SignedSessionClaims = { ...claims, iat, exp };
  const payloadB64 = Buffer.from(JSON.stringify(fullClaims), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', signingKey).update(payloadB64).digest('base64url');
  return {
    token: `bbv1.${payloadB64}.${sigB64}`,
    expiresAt: exp * 1000,
  };
}

/**
 * Verifies an HMAC-SHA256 Bearer session token and returns its claims if valid and unexpired.
 */
export function verifyBridgeSessionToken(
  token: string,
  signingKey: Buffer,
  nowSec = Math.floor(Date.now() / 1000),
): SignedSessionClaims | null {
  if (typeof token !== 'string' || !token.startsWith('bbv1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  const expectedSig = crypto.createHmac('sha256', signingKey).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SignedSessionClaims;
    if (
      typeof parsed.sub !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Extracts a Bearer token from an Authorization header.
 */
export function extractBearerToken(authHeader: string | undefined): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match && match[1].trim() ? match[1].trim() : null;
}

/**
 * Issues and consumes short-lived single-use SSE stream tickets so Bearer tokens
 * never appear in query strings or proxy access logs.
 */
export class StreamTicketStore {
  private readonly tickets = new Map<string, StreamTicketRecord>();

  issue(sessionId: string, ownerSub: string, ttlMs = 30_000): StreamTicketRecord {
    this.prune();
    const ticket = `sse_${crypto.randomBytes(24).toString('base64url')}`;
    const record: StreamTicketRecord = {
      ticket,
      sessionId,
      ownerSub,
      expiresAt: Date.now() + ttlMs,
    };
    this.tickets.set(ticket, record);
    return record;
  }

  consume(ticket: string, sessionId: string): StreamTicketRecord | null {
    this.prune();
    const rec = this.tickets.get(ticket);
    if (!rec) return null;
    this.tickets.delete(ticket);
    if (rec.sessionId !== sessionId || rec.expiresAt < Date.now()) {
      return null;
    }
    return rec;
  }

  private prune(): void {
    const now = Date.now();
    for (const [k, v] of this.tickets.entries()) {
      if (v.expiresAt < now) this.tickets.delete(k);
    }
  }
}

export interface NormalizedAgentTurn {
  sessionId?: string;
  source: string;
  agentName: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  projectKey?: string;
  ticketKey?: string;
  mission?: {
    id: string;
    name: string;
    task: string;
    status: 'running' | 'awaiting_gate' | 'completed' | 'queued';
    progress: number;
    etaSeconds: number;
    gpuPercent: number;
    vramGb: number;
    hostNode: string;
  };
  telemetry?: {
    hostName: string;
    cpuPercent: number;
    ramUsedGb: number;
    ramTotalGb: number;
    gpuPercent: number;
    vramUsedGb: number;
    vramTotalGb: number;
  };
}

/**
 * Validates and normalizes an inbound Cursor / cloud / local agent turn payload.
 */
export function normalizeInboundAgentTurn(raw: unknown): NormalizedAgentTurn {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Turn payload must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const contentRaw =
    typeof obj.content === 'string'
      ? obj.content
      : typeof obj.message === 'string'
        ? obj.message
        : typeof obj.text === 'string'
          ? obj.text
          : '';
  const content = contentRaw.trim().slice(0, 4000);
  if (!content) {
    throw new Error('Turn payload requires non-empty "content" (or "message"/"text").');
  }

  const rawRole = String(obj.role ?? 'assistant').toLowerCase();
  const role: 'user' | 'assistant' | 'system' =
    rawRole === 'user' || rawRole === 'human'
      ? 'user'
      : rawRole === 'system'
        ? 'system'
        : 'assistant';

  const source =
    typeof obj.source === 'string' && obj.source.trim()
      ? obj.source.trim().slice(0, 40)
      : 'cursor-agent';

  const agentName =
    typeof obj.agent_name === 'string' && obj.agent_name.trim()
      ? obj.agent_name.trim().slice(0, 48)
      : typeof obj.agentName === 'string' && obj.agentName.trim()
        ? obj.agentName.trim().slice(0, 48)
        : source;

  const sessionId =
    typeof obj.session_id === 'string' && obj.session_id.trim()
      ? obj.session_id.trim().slice(0, 80)
      : typeof obj.sessionId === 'string' && obj.sessionId.trim()
        ? obj.sessionId.trim().slice(0, 80)
        : undefined;

  const projectKey =
    typeof obj.project_key === 'string' && obj.project_key.trim()
      ? obj.project_key.trim().toUpperCase().slice(0, 12)
      : typeof obj.projectKey === 'string' && obj.projectKey.trim()
        ? obj.projectKey.trim().toUpperCase().slice(0, 12)
        : undefined;

  const ticketKey =
    typeof obj.ticket_key === 'string' && obj.ticket_key.trim()
      ? obj.ticket_key.trim().toUpperCase().slice(0, 24)
      : typeof obj.ticketKey === 'string' && obj.ticketKey.trim()
        ? obj.ticketKey.trim().toUpperCase().slice(0, 24)
        : undefined;

  let mission: NormalizedAgentTurn['mission'];
  if (obj.mission && typeof obj.mission === 'object') {
    const m = obj.mission as Record<string, unknown>;
    const validStatuses = new Set(['running', 'awaiting_gate', 'completed', 'queued']);
    const rawStatus = String(m.status ?? 'running');
    const clampedProgress = Math.max(0, Math.min(100, Math.round(Number(m.progress ?? 50) || 0)));
    mission = {
      id:
        typeof m.id === 'string' && m.id.trim()
          ? m.id.trim().slice(0, 64)
          : `live-${source}-${Date.now().toString(36)}`,
      name:
        typeof m.name === 'string' && m.name.trim()
          ? m.name.trim().slice(0, 48)
          : agentName,
      task:
        typeof m.task === 'string' && m.task.trim()
          ? m.task.trim().slice(0, 180)
          : content.slice(0, 140),
      status: validStatuses.has(rawStatus)
        ? (rawStatus as 'running' | 'awaiting_gate' | 'completed' | 'queued')
        : 'running',
      progress: clampedProgress,
      etaSeconds: Math.max(0, Math.round(Number(m.eta_seconds ?? m.etaSeconds ?? 0) || 0)),
      gpuPercent: Math.max(0, Math.min(100, Math.round(Number(m.gpu_percent ?? m.gpuPercent ?? 0) || 0))),
      vramGb: Math.max(0, Number(Number(m.vram_gb ?? m.vramGb ?? 0).toFixed(1)) || 0),
      hostNode:
        typeof m.host_node === 'string' && m.host_node.trim()
          ? m.host_node.trim().slice(0, 48)
          : typeof m.hostNode === 'string' && m.hostNode.trim()
            ? m.hostNode.trim().slice(0, 48)
            : source,
    };
  }

  let telemetry: NormalizedAgentTurn['telemetry'];
  if (obj.telemetry && typeof obj.telemetry === 'object') {
    const t = obj.telemetry as Record<string, unknown>;
    telemetry = {
      hostName:
        typeof t.host_name === 'string' && t.host_name.trim()
          ? t.host_name.trim().slice(0, 48)
          : typeof t.hostName === 'string' && t.hostName.trim()
            ? t.hostName.trim().slice(0, 48)
            : 'remote-agent-host',
      cpuPercent: Math.max(0, Math.min(100, Math.round(Number(t.cpu_percent ?? t.cpuPercent ?? 0) || 0))),
      ramUsedGb: Math.max(0, Number(Number(t.ram_used_gb ?? t.ramUsedGb ?? 0).toFixed(1)) || 0),
      ramTotalGb: Math.max(1, Number(Number(t.ram_total_gb ?? t.ramTotalGb ?? 16).toFixed(1)) || 16),
      gpuPercent: (() => {
        const raw = t.gpu_percent ?? t.gpuPercent;
        if (raw === undefined || raw === null || raw === '') return 0;
        return Math.max(0, Math.min(100, Math.round(Number(raw) || 0)));
      })(),
      vramUsedGb: (() => {
        const raw = t.vram_used_gb ?? t.vramUsedGb;
        if (raw === undefined || raw === null || raw === '') return 0;
        return Math.max(0, Number(Number(raw).toFixed(1)) || 0);
      })(),
      // Do not invent a 24 GB VRAM ceiling — omit via 0 when unset (host adapter-or-omit).
      vramTotalGb: (() => {
        const raw = t.vram_total_gb ?? t.vramTotalGb;
        if (raw === undefined || raw === null || raw === '') return 0;
        return Math.max(0, Number(Number(raw).toFixed(1)) || 0);
      })(),
    };
  }

  return {
    sessionId,
    source,
    agentName,
    role,
    content,
    projectKey,
    ticketKey,
    mission,
    telemetry,
  };
}
