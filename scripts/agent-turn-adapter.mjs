#!/usr/bin/env node
/**
 * BlackBoard Cursor / Cloud Agent Turn Adapter (zero dependencies, Node 18+)
 *
 * Pushes real agent turns, mission progress, and host telemetry into either:
 *   1) BlackBoard's built-in /v1/ingest/turn endpoint (default), OR
 *   2) An external studio_website_agent_bridge (/v1/sessions/:id/messages) via --mode bridge-message
 *
 * Single turn:
 *   node scripts/agent-turn-adapter.mjs \
 *     --url http://localhost:3000 \
 *     --token "$AGENT_INGEST_TOKEN" \
 *     --source cursor-agent \
 *     --agent "Cursor Composer" \
 *     --ticket ROBO-101 \
 *     --message "Patched PID clamp and verified 20 unit tests." \
 *     --progress 85 --status running
 *
 * Continuous JSONL log watcher (tails Cursor/cloud agent JSONL output live):
 *   node scripts/agent-turn-adapter.mjs \
 *     --url https://your-blackboard-host.run.app \
 *     --token "$AGENT_INGEST_TOKEN" \
 *     --watch ./cursor-turns.jsonl
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

function collectLocalTelemetry(args = {}) {
  const totalMem = os.totalmem();
  const usedMem = totalMem - os.freemem();
  const cores = Math.max(1, os.cpus().length);
  const load = os.loadavg()[0] || 0;
  const computedCpu = Math.min(100, Math.max(1, Math.round((load / cores) * 100)));
  const gpuLoad = args['gpu-load'] !== undefined ? Number(args['gpu-load']) : 0;
  const cpuLoad = args['cpu-load'] !== undefined ? Number(args['cpu-load']) : computedCpu;
  const vramUsed = args['vram-used'] !== undefined ? Number(args['vram-used']) : 0;
  const vramTotal = args['vram-total'] !== undefined ? Number(args['vram-total']) : 24;
  return {
    host_name: args['host-name'] || os.hostname(),
    cpu_percent: Number.isFinite(cpuLoad) ? Math.min(100, Math.max(0, Math.round(cpuLoad))) : computedCpu,
    ram_used_gb: Number((usedMem / 1024 ** 3).toFixed(1)),
    ram_total_gb: Number((totalMem / 1024 ** 3).toFixed(1)),
    gpu_percent: Number.isFinite(gpuLoad) ? Math.min(100, Math.max(0, Math.round(gpuLoad))) : 0,
    vram_used_gb: Number.isFinite(vramUsed) ? Math.max(0, Number(vramUsed.toFixed(1))) : 0,
    vram_total_gb: Number.isFinite(vramTotal) && vramTotal > 0 ? Number(vramTotal.toFixed(1)) : 24,
  };
}

async function postTurn(baseUrl, token, payload, mode, sessionId) {
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  const endpoint =
    mode === 'bridge-message' && sessionId
      ? `${cleanUrl}/v1/sessions/${encodeURIComponent(sessionId)}/messages`
      : `${cleanUrl}/v1/ingest/turn`;

  const body =
    mode === 'bridge-message' && sessionId
      ? {
          role: payload.role || 'assistant',
          content: payload.content,
          text: payload.content,
          source: payload.source,
          agent_name: payload.agent_name,
        }
      : payload;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${endpoint}: ${text}`);
  }
  return JSON.parse(text || '{}');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = args.url || process.env.BLACKBOARD_URL || 'http://localhost:3000';
  const token = args.token || process.env.AGENT_INGEST_TOKEN || '';
  const mode = args.mode || 'ingest';
  const sessionId = args.session || process.env.BLACKBOARD_SESSION_ID || undefined;
  const source = args.source || 'cursor-agent';
  const agentName = args.agent || 'Cursor Composer';

  if (!token) {
    console.error(
      'Missing Bearer token. Pass --token <token> or set AGENT_INGEST_TOKEN in your environment.',
    );
    process.exit(1);
  }

  // Mode A: Tail a JSONL file written by Cursor / CI / custom agent runner
  if (args.watch) {
    const filePath = path.resolve(args.watch);
    console.log(`[adapter] Watching ${filePath} -> ${baseUrl} (${mode})`);
    let offset = 0;

    const drain = async () => {
      if (!fs.existsSync(filePath)) return;
      const stat = fs.statSync(filePath);
      if (stat.size < offset) offset = 0;
      if (stat.size === offset) return;
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(stat.size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      fs.closeSync(fd);
      offset = stat.size;

      const lines = buf
        .toString('utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          const payload = {
            session_id: parsed.session_id || sessionId,
            source: parsed.source || source,
            agent_name: parsed.agent_name || agentName,
            role: parsed.role || 'assistant',
            content: parsed.content || parsed.message || parsed.text || line,
            project_key: parsed.project_key || args.project,
            ticket_key: parsed.ticket_key || args.ticket,
            mission: parsed.mission,
            telemetry: parsed.telemetry || (args.telemetry === 'true' ? collectLocalTelemetry() : undefined),
          };
          const out = await postTurn(baseUrl, token, payload, mode, sessionId);
          console.log(`[adapter] Pushed turn -> session=${out.session_id || sessionId || 'ok'}`);
        } catch (err) {
          console.error('[adapter] Failed to push line:', err instanceof Error ? err.message : err);
        }
      }
    };

    await drain();
    setInterval(() => {
      void drain();
    }, 1500);
    return;
  }

  // Mode B: Push a single turn immediately
  const message = args.message || args.content;
  if (!message) {
    console.error('Provide --message "..." or --watch <file.jsonl>.');
    process.exit(1);
  }

  const shouldIncludeTelemetry =
    args.telemetry === 'true' ||
    args['gpu-load'] !== undefined ||
    args['cpu-load'] !== undefined ||
    args['vram-used'] !== undefined;

  const payload = {
    session_id: sessionId,
    source,
    agent_name: agentName,
    role: args.role || 'assistant',
    content: message,
    project_key: args.project,
    ticket_key: args.ticket,
    mission:
      args.progress !== undefined || args.status || args.task
        ? {
            id: args['mission-id'] || `live-${source}-${(args.ticket || 'run').toLowerCase()}`,
            name: agentName,
            task: args.task || message.slice(0, 120),
            status: args.status || 'running',
            progress: Number(args.progress ?? 50),
            eta_seconds: Number(args.eta ?? 0),
            gpu_percent: args['gpu-load'] !== undefined ? Number(args['gpu-load']) : 0,
            vram_gb: args['vram-used'] !== undefined ? Number(args['vram-used']) : 0,
            host_node: args['host-name'] || os.hostname(),
          }
        : undefined,
    telemetry: shouldIncludeTelemetry ? collectLocalTelemetry(args) : undefined,
  };

  const out = await postTurn(baseUrl, token, payload, mode, sessionId);
  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error('[adapter] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
