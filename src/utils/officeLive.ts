/**
 * Carousel Office Live (:8899) client — matches game `office_live.rs` contracts.
 * Soft-fails when Office URL / pair token unset. End users never paste pair tokens;
 * operators may set KUROSHIO_PAIR_TOKEN / KUROSHIO_PAIR_TOKEN_FILE for loopback auto-pair.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PAIR_PREFIX = 'kuroshio-pair-v1:';
export const DEFAULT_OFFICE_URL = 'http://127.0.0.1:8899';
export const OFFICE_TOOL_DASHBOARDS_CONTRACT = 'office-tool-dashboards-v1';

export interface OfficeWorkforceRow {
  agent_id: string;
  name: string;
  role: string;
  state: string;
}

export interface OfficePresenceRow {
  agent_id: string;
  device_id?: string;
  phase?: string;
  online?: boolean;
  sleeping?: boolean;
}

export interface OfficeSurfaceEntry {
  id: string;
  kind: string;
  label: string;
  is_default: boolean;
  json_path?: string;
  wall_png?: string;
  a2ui_surface_id?: string;
}

export interface OfficeSurfacesCatalog {
  contract: string;
  default_surface: string;
  surfaces: OfficeSurfaceEntry[];
  wall_tiles: Array<Record<string, unknown>>;
  sidebar_shortcuts: Array<Record<string, unknown>>;
}

export interface OfficePairState {
  paired: boolean;
  bearer?: string;
  deviceId?: string;
  managerName?: string;
  attention?: string;
  source: 'env' | 'file' | 'none';
  error?: string;
}

export interface OfficeLiveStatusSnapshot {
  officeUrl: string;
  reachable: boolean;
  paired: boolean;
  managerName?: string;
  attention?: string;
  tlsDetail?: string;
  workforce: OfficeWorkforceRow[];
  presence: OfficePresenceRow[];
  surfaces?: OfficeSurfacesCatalog;
  wallPngPaths: { planning?: string; ideas?: string };
  holodeckConnected: boolean;
  liveBadge: 'LIVE · office' | 'LOCAL | pair for live';
  statusLine: string;
  error?: string;
}

export type PresenceKind = 'online' | 'sleeping' | 'unknown';

export function classifyPresenceStatus(status: string): PresenceKind {
  const s = status.trim().toLowerCase();
  if (!s || s === 'unknown' || s.startsWith('pairing')) return 'unknown';
  const sleep = ['sleep', 'offline', 'away', 'disconnected', 'down', 'stale', 'powered_off'];
  if (sleep.some((m) => s.includes(m))) return 'sleeping';
  const online = [
    'online',
    'available',
    'active',
    'busy',
    'focus',
    'working',
    'patrol',
    'meeting',
    'live',
    'ready',
    'ok',
  ];
  if (online.some((m) => s.includes(m))) return 'online';
  return 'online';
}

/** Local-vs-live status strings (game parity). */
export function localVsLiveStatus(
  kind: 'levi' | 'focus' | 'ptt',
  live: boolean,
  armedOrOpen: boolean,
  detail?: string,
): string {
  if (live && detail) return detail;
  if (kind === 'levi') {
    return armedOrOpen
      ? 'Levi 1:1 OPEN (local) | pair for live dispatch'
      : 'Levi 1:1 closed';
  }
  if (kind === 'focus') {
    return armedOrOpen
      ? 'DeepFocus ON (local) | pair for desktop sync'
      : 'Focus Available (local)';
  }
  return armedOrOpen ? 'PTT ARMED (local) | pair for voice STT' : 'PTT disarmed';
}

export function normalizeOfficeUrl(raw?: string | null): string {
  const trimmed = (raw || DEFAULT_OFFICE_URL).trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_OFFICE_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function resolveOfficeUrlFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return normalizeOfficeUrl(
    env.KUROSHIO_OFFICE_URL?.trim() || env.VITE_OFFICE_URL?.trim() || DEFAULT_OFFICE_URL,
  );
}

/** Load operator pair token from env / known loopback files — never invent one. */
export function loadPairTokenFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { token: string; source: 'env' | 'file' } | null {
  const inline = env.KUROSHIO_PAIR_TOKEN?.trim();
  if (inline?.startsWith(PAIR_PREFIX)) {
    return { token: inline, source: 'env' };
  }

  const candidates: string[] = [];
  const fileEnv = env.KUROSHIO_PAIR_TOKEN_FILE?.trim();
  if (fileEnv) candidates.push(fileEnv);
  const home = env.HOME || os.homedir();
  if (home) {
    candidates.push(path.join(home, '.cache', 'kuroshio', 'pair_token.txt'));
  }
  candidates.push('/tmp/pair_token.txt');

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const token = fs.readFileSync(candidate, 'utf8').trim();
      if (token.startsWith(PAIR_PREFIX)) {
        return { token, source: 'file' };
      }
    } catch {
      // Soft-fail: unreadable path
    }
  }
  return null;
}

export function parseWorkforceRows(val: unknown): OfficeWorkforceRow[] {
  if (!val || typeof val !== 'object') return [];
  const root = val as Record<string, unknown>;
  const list = Array.isArray(root.agents)
    ? root.agents
    : Array.isArray(root.workforce)
      ? root.workforce
      : Array.isArray(root)
        ? root
        : [];
  const rows: OfficeWorkforceRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const agent_id = String(r.agent_id ?? r.agentId ?? r.id ?? '').trim();
    const name = String(r.name ?? r.display_name ?? r.displayName ?? agent_id).trim();
    const role = String(r.role ?? r.title ?? '').trim();
    const state = String(r.state ?? r.status ?? r.phase ?? 'unknown').trim();
    if (!agent_id && !name) continue;
    rows.push({
      agent_id: agent_id || name,
      name: name || agent_id,
      role,
      state,
    });
  }
  return rows;
}

export function parsePresenceEnvelope(val: unknown): OfficePresenceRow[] {
  if (!val || typeof val !== 'object') return [];
  const root = val as Record<string, unknown>;
  const list = Array.isArray(root.agents) ? root.agents : [];
  const rows: OfficePresenceRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const agent_id = String(r.agent_id ?? r.agentId ?? '').trim();
    if (!agent_id) continue;
    rows.push({
      agent_id,
      device_id: typeof r.device_id === 'string' ? r.device_id : undefined,
      phase: typeof r.phase === 'string' ? r.phase : undefined,
      online: typeof r.online === 'boolean' ? r.online : undefined,
      sleeping: typeof r.sleeping === 'boolean' ? r.sleeping : undefined,
    });
  }
  return rows;
}

export function parseOfficeSurfacesCatalog(val: unknown): OfficeSurfacesCatalog {
  if (!val || typeof val !== 'object') {
    return builtinSurfacesCatalog();
  }
  const root = val as Record<string, unknown>;
  const surfacesRaw = Array.isArray(root.surfaces) ? root.surfaces : [];
  const surfaces: OfficeSurfaceEntry[] = surfacesRaw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({
      id: String(s.id ?? ''),
      kind: String(s.kind ?? 'wall'),
      label: String(s.label ?? s.id ?? ''),
      is_default: Boolean(s.is_default ?? s.default),
      json_path: typeof s.json_path === 'string' ? s.json_path : undefined,
      wall_png:
        typeof s.wall_png === 'string'
          ? s.wall_png
          : typeof (s.routes as Record<string, unknown> | undefined)?.wall_png === 'string'
            ? String((s.routes as Record<string, unknown>).wall_png)
            : undefined,
      a2ui_surface_id:
        typeof s.a2ui_surface_id === 'string' ? s.a2ui_surface_id : undefined,
    }))
    .filter((s) => s.id);

  return {
    contract: String(root.contract ?? 'office-surfaces'),
    default_surface: String(root.default_surface ?? 'blackboard'),
    surfaces: surfaces.length ? surfaces : builtinSurfacesCatalog().surfaces,
    wall_tiles: Array.isArray(root.wall_tiles) ? (root.wall_tiles as Array<Record<string, unknown>>) : [],
    sidebar_shortcuts: Array.isArray(root.sidebar_shortcuts)
      ? (root.sidebar_shortcuts as Array<Record<string, unknown>>)
      : [],
  };
}

export function builtinSurfacesCatalog(): OfficeSurfacesCatalog {
  return {
    contract: OFFICE_TOOL_DASHBOARDS_CONTRACT,
    default_surface: 'blackboard',
    surfaces: [
      {
        id: 'blackboard',
        kind: 'wall',
        label: 'Planning',
        is_default: true,
        json_path: '/api/blackboard',
        wall_png: '/api/blackboard/wall.png',
      },
      {
        id: 'ideas',
        kind: 'wall',
        label: 'Idea Generating',
        is_default: false,
        json_path: '/api/ideas',
        wall_png: '/api/ideas/wall.png',
      },
    ],
    wall_tiles: [],
    sidebar_shortcuts: [],
  };
}

export function summarizeTlsProbe(val: unknown): string {
  if (!val || typeof val !== 'object') return 'TLS probe: empty';
  const r = val as Record<string, unknown>;
  const status = String(r.status ?? r.state ?? r.ok ?? 'ok');
  const protocol = typeof r.protocol === 'string' ? r.protocol : undefined;
  const cipher = typeof r.cipher === 'string' ? r.cipher : undefined;
  const parts = [`TLS ${status}`];
  if (protocol) parts.push(protocol);
  if (cipher) parts.push(cipher);
  return parts.join(' · ');
}

export interface OfficeHttpResult {
  ok: boolean;
  status: number;
  json?: unknown;
  text?: string;
  error?: string;
}

export async function officeFetch(
  officeUrl: string,
  method: string,
  apiPath: string,
  opts?: {
    bearer?: string | null;
    body?: string | Buffer | null;
    contentType?: string;
    timeoutMs?: number;
  },
): Promise<OfficeHttpResult> {
  const base = normalizeOfficeUrl(officeUrl);
  const url = `${base}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts?.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts?.contentType) headers['Content-Type'] = opts.contentType;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 4_000);
  try {
    const rawBody = opts?.body ?? undefined;
    const body: BodyInit | undefined =
      rawBody == null
        ? undefined
        : typeof rawBody === 'string'
          ? rawBody
          : new Uint8Array(rawBody);
    const res = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await res.text();
    let json: unknown;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json,
      text,
      error: res.ok ? undefined : `Office HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Office unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}

export class OfficeLiveClient {
  officeUrl: string;
  bearer: string | null = null;
  deviceId = 'blackboard-host';
  managerId = 'levi';
  managerName = 'Levi';
  attention = 'available';
  pairSource: 'env' | 'file' | 'none' = 'none';
  lastError?: string;
  holodeckEvents: Array<{ at: number; event: string; payload?: unknown }> = [];

  constructor(officeUrl?: string) {
    this.officeUrl = normalizeOfficeUrl(officeUrl || resolveOfficeUrlFromEnv());
  }

  isPaired(): boolean {
    return Boolean(this.bearer);
  }

  async ensurePaired(): Promise<OfficePairState> {
    if (this.bearer) {
      return {
        paired: true,
        bearer: this.bearer,
        deviceId: this.deviceId,
        managerName: this.managerName,
        attention: this.attention,
        source: this.pairSource === 'none' ? 'env' : this.pairSource,
      };
    }
    const loaded = loadPairTokenFromEnv();
    if (!loaded) {
      return {
        paired: false,
        source: 'none',
        error: 'No operator pair token (KUROSHIO_PAIR_TOKEN / file). Soft-fail — GIS handshake unchanged.',
      };
    }
    const body = JSON.stringify({ token: loaded.token });
    const res = await officeFetch(this.officeUrl, 'POST', '/api/agent-inbox/pair', {
      body,
      contentType: 'application/json',
    });
    if (!res.ok || !res.json || typeof res.json !== 'object') {
      this.lastError = res.error || 'Pair failed';
      return { paired: false, source: loaded.source, error: this.lastError };
    }
    const val = res.json as Record<string, unknown>;
    const session = String(val.session_token ?? '').trim();
    if (!session) {
      return { paired: false, source: loaded.source, error: 'Pair response missing session_token' };
    }
    this.bearer = session;
    this.pairSource = loaded.source;
    this.deviceId = String(val.device_id ?? 'blackboard-host');
    const manager = val.manager;
    if (manager && typeof manager === 'object') {
      const m = manager as Record<string, unknown>;
      this.managerName = String(m.display_name ?? m.name ?? 'Levi');
      this.managerId = String(m.id ?? m.agent_id ?? 'levi');
    }
    this.attention = String(val.attention_state ?? 'available');
    return {
      paired: true,
      bearer: this.bearer,
      deviceId: this.deviceId,
      managerName: this.managerName,
      attention: this.attention,
      source: loaded.source,
    };
  }

  async getWorkforce(): Promise<OfficeWorkforceRow[]> {
    await this.ensurePaired();
    if (!this.bearer) return [];
    const res = await officeFetch(this.officeUrl, 'GET', '/api/workforce', {
      bearer: this.bearer,
    });
    if (!res.ok) return [];
    return parseWorkforceRows(res.json);
  }

  async getPresence(): Promise<OfficePresenceRow[]> {
    await this.ensurePaired();
    const res = await officeFetch(this.officeUrl, 'GET', '/api/herdr/agent-presence', {
      bearer: this.bearer,
    });
    if (res.ok) {
      const rows = parsePresenceEnvelope(res.json);
      if (rows.length) return rows;
    }
    // Fallback: workforce rows as presence (game does this too).
    const workforce = await this.getWorkforce();
    return workforce.map((w) => ({
      agent_id: w.agent_id,
      phase: w.state,
      online: classifyPresenceStatus(w.state) === 'online',
      sleeping: classifyPresenceStatus(w.state) === 'sleeping',
    }));
  }

  async getSurfaces(): Promise<OfficeSurfacesCatalog> {
    await this.ensurePaired();
    const res = await officeFetch(this.officeUrl, 'GET', '/api/office/surfaces', {
      bearer: this.bearer,
    });
    if (!res.ok) return builtinSurfacesCatalog();
    return parseOfficeSurfacesCatalog(res.json);
  }

  async probeTls(): Promise<string> {
    await this.ensurePaired();
    const res = await officeFetch(this.officeUrl, 'GET', '/api/tls', {
      bearer: this.bearer,
    });
    if (!res.ok) return `TLS probe soft-fail: ${res.error || 'unreachable'}`;
    return summarizeTlsProbe(res.json);
  }

  async sendDirective(text: string, agentId = 'levi'): Promise<{ ok: boolean; detail: string; live: boolean }> {
    const pair = await this.ensurePaired();
    if (!pair.paired || !this.bearer) {
      return {
        ok: true,
        live: false,
        detail: localVsLiveStatus('levi', false, true),
      };
    }
    const body = JSON.stringify({
      action: 'send_directive',
      agent_id: agentId || this.managerId,
      text,
    });
    const res = await officeFetch(this.officeUrl, 'POST', '/api/agent-inbox/respond', {
      bearer: this.bearer,
      body,
      contentType: 'application/json',
    });
    if (!res.ok) {
      return {
        ok: false,
        live: false,
        detail: localVsLiveStatus('levi', false, true, res.error),
      };
    }
    const seq =
      res.json && typeof res.json === 'object'
        ? Number((res.json as Record<string, unknown>).directive_seq ?? 0)
        : 0;
    return {
      ok: true,
      live: true,
      detail: `Live directive → ${this.managerName} queued (seq ${seq})`,
    };
  }

  async setFocusMode(armed: boolean): Promise<{ ok: boolean; detail: string; live: boolean }> {
    const pair = await this.ensurePaired();
    const mode = armed ? 'deep_focus' : 'available';
    if (!pair.paired || !this.bearer) {
      return { ok: true, live: false, detail: localVsLiveStatus('focus', false, armed) };
    }
    const body = JSON.stringify({ action: 'set_focus_mode', mode });
    const res = await officeFetch(this.officeUrl, 'POST', '/api/agent-inbox/respond', {
      bearer: this.bearer,
      body,
      contentType: 'application/json',
    });
    if (!res.ok) {
      return { ok: false, live: false, detail: localVsLiveStatus('focus', false, armed) };
    }
    const attention =
      res.json && typeof res.json === 'object'
        ? String((res.json as Record<string, unknown>).attention_state ?? mode)
        : mode;
    this.attention = attention;
    return {
      ok: true,
      live: true,
      detail: armed ? `Focus LIVE | ${attention}` : `Focus cleared · ${attention}`,
    };
  }

  async setPtt(armed: boolean): Promise<{ ok: boolean; detail: string; live: boolean }> {
    if (!armed) {
      return { ok: true, live: this.isPaired(), detail: localVsLiveStatus('ptt', true, false) };
    }
    const pair = await this.ensurePaired();
    if (!pair.paired || !this.bearer) {
      return { ok: true, live: false, detail: localVsLiveStatus('ptt', false, true) };
    }
    // Prefer voice probe when possible; fall back to directive arm (wasm game path).
    const wav = silenceWavPcm16(16_000, 200);
    const voicePath = `/api/agent-inbox/voice?target_id=${encodeURIComponent(this.managerId)}&device_id=${encodeURIComponent(this.deviceId)}`;
    const voiceRes = await officeFetch(this.officeUrl, 'POST', voicePath, {
      bearer: this.bearer,
      body: wav,
      contentType: 'audio/wav',
    });
    if (voiceRes.ok) {
      const engine =
        voiceRes.json && typeof voiceRes.json === 'object'
          ? String((voiceRes.json as Record<string, unknown>).engine ?? 'voice_stt')
          : 'voice_stt';
      return { ok: true, live: true, detail: `PTT LIVE · armed · voice POST ok (${engine})` };
    }
    const directive = await this.sendDirective('BlackBoard PTT voice armed in Kuroshio Office.');
    if (directive.live) {
      return { ok: true, live: true, detail: 'PTT LIVE | armed via Office session' };
    }
    return {
      ok: true,
      live: false,
      detail: `PTT armed · voice POST soft-fail: ${voiceRes.error || 'unreachable'}`,
    };
  }

  async pushHerdrTelemetry(agents: Array<Record<string, unknown>>): Promise<boolean> {
    await this.ensurePaired();
    const res = await officeFetch(this.officeUrl, 'POST', '/api/herdr/agent-telemetry', {
      bearer: this.bearer,
      body: JSON.stringify({ agents }),
      contentType: 'application/json',
    });
    return res.ok;
  }

  wallPngUrl(kind: 'planning' | 'ideas'): string {
    const p =
      kind === 'planning' ? '/api/blackboard/wall.png' : '/api/ideas/wall.png';
    return `${this.officeUrl}${p}`;
  }

  recordHolodeckSse(event: string, payload?: unknown): void {
    this.holodeckEvents = [
      { at: Date.now(), event, payload },
      ...this.holodeckEvents,
    ].slice(0, 40);
  }

  async snapshot(): Promise<OfficeLiveStatusSnapshot> {
    const pair = await this.ensurePaired();
    let reachable = false;
    let tlsDetail: string | undefined;
    let workforce: OfficeWorkforceRow[] = [];
    let presence: OfficePresenceRow[] = [];
    let surfaces: OfficeSurfacesCatalog | undefined;
    let error: string | undefined;

    const publicProbe = await officeFetch(this.officeUrl, 'GET', '/api/agent-inbox/state', {
      timeoutMs: 2500,
    });
    reachable = publicProbe.ok || publicProbe.status > 0;
    if (publicProbe.ok && publicProbe.json && typeof publicProbe.json === 'object') {
      const val = publicProbe.json as Record<string, unknown>;
      const manager = val.manager;
      if (manager && typeof manager === 'object') {
        this.managerName = String(
          (manager as Record<string, unknown>).display_name ?? this.managerName,
        );
      }
      if (typeof val.attention_state === 'string') {
        this.attention = val.attention_state;
      }
    }

    if (pair.paired) {
      try {
        workforce = await this.getWorkforce();
        presence = await this.getPresence();
        surfaces = await this.getSurfaces();
        tlsDetail = await this.probeTls();
        reachable = true;
      } catch (err) {
        error = err instanceof Error ? err.message : 'Office snapshot failed';
      }
    } else {
      error = pair.error;
      surfaces = builtinSurfacesCatalog();
    }

    const live = pair.paired && reachable && (workforce.length > 0 || presence.some((p) => p.online));
    // LIVE only when paired + presence/workforce proves wake (sample never wakes).
    const hasLivePresence =
      presence.some((p) => p.online === true || classifyPresenceStatus(p.phase || '') === 'online') ||
      workforce.some((w) => classifyPresenceStatus(w.state) === 'online');

    const liveBadge =
      pair.paired && reachable && hasLivePresence
        ? 'LIVE · office'
        : 'LOCAL | pair for live';

    return {
      officeUrl: this.officeUrl,
      reachable,
      paired: pair.paired,
      managerName: this.managerName,
      attention: this.attention,
      tlsDetail,
      workforce,
      presence,
      surfaces,
      wallPngPaths: {
        planning: this.wallPngUrl('planning'),
        ideas: this.wallPngUrl('ideas'),
      },
      holodeckConnected: this.holodeckEvents.length > 0,
      liveBadge,
      statusLine: live
        ? `Office live · ${this.managerName} · ${this.attention}`
        : pair.paired
          ? `Paired · waiting for live presence (${this.managerName})`
          : 'Office standalone / local | operator pair for live',
      error,
    };
  }
}

function silenceWavPcm16(sampleRate: number, millis: number): Buffer {
  const samples = Math.floor((sampleRate * millis) / 1000);
  const dataLen = samples * 2;
  const out = Buffer.alloc(44 + dataLen);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataLen, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataLen, 40);
  // silence already zero-filled
  return out;
}

/** Map a BB ingest turn into a herdr agent row when dual-writing. */
export function ingestTurnToHerdrRow(turn: {
  agentName: string;
  source: string;
  content: string;
  ticketKey?: string;
}): Record<string, unknown> {
  return {
    agent_id: turn.agentName.toLowerCase().replace(/\s+/g, '_') || 'blackboard_agent',
    x: 0,
    z: 0,
    phase: 'blackboard_ingest',
    zone_id: 'blackboard_mission_control',
    zone_label: 'BlackBoard Mission Control',
    noted_issue: turn.ticketKey || '',
    api_key_used: turn.source,
    tasks_completed: 0,
    summary: turn.content.slice(0, 120),
  };
}
