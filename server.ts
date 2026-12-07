import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Type } from '@google/genai';
import {
  GENESIS_HASH,
  computeKeyFingerprint,
  createChainedAuditEntry,
  serializeGateSigningPayload,
  verifyAuditChain,
} from './src/utils/cryptoAudit';
import {
  applyGateTransition,
  mergeStrokeIdempotent,
  removeStrokeById,
  upsertAvatarClamped,
  upsertDocumentLww,
} from './src/utils/workspaceLogic';
import type {
  AuditLogEntry,
  AvatarUser,
  GenerativeAgentMessageCard,
  GenerativeCard,
  HostTelemetry,
  PermissionGate,
  SharedDocument,
  SketchStroke,
  SubAgentMission,
  WorkspaceState,
} from './src/types/blackboard';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Server-side Gemini client (never exposed to browser)
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please attach your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Paired zero-trust hardware keys stored in server memory
interface RegisteredDevice {
  deviceId: string;
  keyFingerprint: string;
  publicKeyObject: crypto.KeyObject;
  pairedAt: number;
}

const pairedDevices = new Map<string, RegisteredDevice>();
const usedNonces = new Set<string>();

// Authoritative workspace state
const initialTime = Date.now() - 1000 * 60 * 14;

const workspace: WorkspaceState = {
  roomId: 'studio-alpha',
  backdropUrl: '/src/assets/images/sample_pcb_bench_1796512656846.jpg',
  strokes: [
    {
      id: 'seed-stroke-1',
      authorId: 'avatar-maya',
      authorName: 'Maya Chen',
      tool: 'circle',
      color: '#60A5FA',
      width: 3,
      points: [
        { x: 185, y: 245 },
        { x: 270, y: 245 },
      ],
      createdAt: initialTime + 3000,
    },
    {
      id: 'seed-stroke-2',
      authorId: 'avatar-liam',
      authorName: 'Liam Patel',
      tool: 'arrow',
      color: '#F59E0B',
      width: 3,
      points: [
        { x: 272, y: 245 },
        { x: 435, y: 255 },
      ],
      createdAt: initialTime + 8000,
    },
  ],
  documents: [
    {
      id: 'doc-actuator-spec',
      title: 'RA-4000-X Rotary Actuator Spec',
      kind: 'spec',
      content:
        'Target torque: 4.8 Nm continuous at 12V. STM32F407 controller routes CAN bus telemetry over 1 Mbps interface. Verify heatsink clearance around servo headers 1–6 before CNC export.',
      authorName: 'Maya Chen',
      updatedAt: initialTime + 20000,
      tags: ['Hardware', 'Actuator', 'CAN-Bus'],
    },
    {
      id: 'doc-mesh-notes',
      title: 'WireGuard Mesh Sync Architecture',
      kind: 'note',
      content:
        'Companion client connects over encrypted peer-to-peer mesh (100.64.12.8) with zero public ports exposed. Offline voice and sketch commands persist in local IndexedDB queue until signal returns.',
      authorName: 'Liam Patel',
      updatedAt: initialTime + 45000,
      tags: ['Mesh', 'Local-First', 'Sync'],
    },
    {
      id: 'doc-firmware-patch',
      title: 'PID Loop Damping Patch',
      kind: 'code',
      content:
        'const KP = 1.42;\nconst KI = 0.08;\nconst KD = 0.24;\n// Clamp output duty cycle to prevent thermal overshoot\nexport function computePwm(err: number, dErr: number) {\n  return Math.max(-0.85, Math.min(0.85, KP * err + KD * dErr));\n}',
      authorName: 'Personal Agent',
      updatedAt: initialTime + 70000,
      tags: ['Firmware', 'Control'],
    },
  ],
  avatars: [
    {
      id: 'avatar-jarvis',
      name: 'Your Agent',
      role: 'Personal Agent',
      color: '#3B82F6',
      visorColor: '#93C5FD',
      x: 0,
      z: -1.8,
      rotationY: 0,
      status: 'commanding',
      isJarvis: true,
    },
    {
      id: 'avatar-maya',
      name: 'Maya Chen',
      role: 'Hardware Architect',
      color: '#10B981',
      visorColor: '#A7F3D0',
      x: -2.4,
      z: 1.2,
      rotationY: 0.45,
      status: 'sketching',
    },
    {
      id: 'avatar-liam',
      name: 'Liam Patel',
      role: 'Systems Engineer',
      color: '#F59E0B',
      visorColor: '#FDE68A',
      x: 2.3,
      z: 1.5,
      rotationY: -0.5,
      status: 'reviewing',
    },
  ],
  gates: [
    {
      id: 'gate-prod-push',
      title: 'Push STM32 firmware to release/v3.2',
      summary:
        'Sub-agent verified unit benches and wants to push signed PID damping commit to production hardware branch.',
      agentName: 'Firmware-CI Agent',
      hostMachine: 'workstation-atlas (100.64.12.8)',
      category: 'git_push',
      riskLevel: 'high',
      requiresBiometric: true,
      payload: 'git push --signed origin release/v3.2-actuator-pid',
      createdAt: Date.now() - 1000 * 60 * 4,
      status: 'pending',
    },
    {
      id: 'gate-cloud-gpu',
      title: 'Provision 4x H100 finite-element batch',
      summary:
        'Run thermal & stress simulation on circled RA-4000-X aluminum housing mesh before milling.',
      agentName: 'FEA-Solver Agent',
      hostMachine: 'workstation-atlas (100.64.12.8)',
      category: 'cloud_spend',
      riskLevel: 'medium',
      requiresBiometric: false,
      payload: 'modal run fea_thermal.py --mesh ra4000x_rev3.step --budget-cap 14.50',
      estimatedCost: '$14.50 max cap',
      createdAt: Date.now() - 1000 * 60 * 2,
      status: 'pending',
    },
    {
      id: 'gate-vault-unlock',
      title: 'Unlock Hardware Signing Vault',
      summary:
        'Decrypt bootloader signing certificate for flashing the connected ROBO-CTRL v3.1 controller board.',
      agentName: 'Enclave-Bridge',
      hostMachine: 'workstation-atlas (100.64.12.8)',
      category: 'vault_unlock',
      riskLevel: 'critical',
      requiresBiometric: true,
      payload: 'vault unseal --key-slot=enclave-0 --scope=bootloader-sign --ttl=300s',
      createdAt: Date.now() - 1000 * 45,
      status: 'pending',
    },
  ],
  missions: [
    {
      id: 'mission-cad',
      name: 'CAD-Synthesizer',
      task: 'Generating STEP flange tolerances for RA-4000-X',
      status: 'running',
      progress: 74,
      etaSeconds: 42,
      gpuPercent: 62,
      vramGb: 11.4,
      hostNode: 'atlas-gpu-0',
    },
    {
      id: 'mission-ci',
      name: 'Firmware-CI Agent',
      task: 'Waiting on signed approval for release/v3.2 push',
      status: 'awaiting_gate',
      progress: 92,
      etaSeconds: 15,
      gpuPercent: 8,
      vramGb: 1.2,
      hostNode: 'atlas-cpu-2',
    },
    {
      id: 'mission-memory',
      name: 'Memory-Graph Indexer',
      task: 'Clustering blackboard sketches & specs into vector graph',
      status: 'running',
      progress: 48,
      etaSeconds: 68,
      gpuPercent: 24,
      vramGb: 4.8,
      hostNode: 'atlas-gpu-1',
    },
  ],
  cards: [
    {
      id: 'card-seed-summary',
      type: 'summary',
      title: 'Session Digest: Actuator & Mesh Sync',
      overview:
        'Team annotated the RA-4000-X actuator coupling and ROBO-CTRL v3.1 MCU routing. Your agent extracted firmware damping changes and queued thermal FEA verification.',
      keyDecisions: [
        'Clamp PID output duty cycle to ±85% to protect servo headers 1–6.',
        'Maintain zero open public ports using WireGuard mesh (100.64.12.8).',
        'Require biometric step-up signatures on production branch pushes and vault unlocks.',
      ],
      actionItems: [
        { owner: 'Maya Chen', task: 'Confirm 2.4mm clearance on actuator gear flange', priority: 'high' },
        { owner: 'Liam Patel', task: 'Benchmark offline IndexedDB command replay latency', priority: 'normal' },
      ],
      memoryNodes: [
        { id: 'n-actuator', label: 'RA-4000-X Actuator', category: 'component' },
        { id: 'n-stm32', label: 'STM32F407 MCU', category: 'component' },
        { id: 'n-pid', label: 'PID Duty Clamp ±85%', category: 'decision' },
        { id: 'n-mesh', label: 'WireGuard Mesh Sync', category: 'concept' },
        { id: 'n-fea', label: 'Thermal FEA Batch', category: 'action' },
      ],
      memoryEdges: [
        { from: 'n-stm32', to: 'n-actuator', relation: 'drives' },
        { from: 'n-pid', to: 'n-stm32', relation: 'stabilizes' },
        { from: 'n-fea', to: 'n-actuator', relation: 'validates' },
        { from: 'n-mesh', to: 'n-stm32', relation: 'streams_telemetry' },
      ],
      createdAt: initialTime + 90000,
    },
    {
      id: 'card-seed-diff',
      type: 'diff',
      title: 'Firmware Patch: actuator_pid.ts',
      filePath: 'firmware/src/control/actuator_pid.ts',
      summary: 'Adds thermal saturation clamp and derivative filter to prevent gear backlash.',
      hunks: [
        { type: 'context', line: 'export function computeTorqueDuty(err: number, dErr: number) {' },
        { type: 'remove', line: '  const raw = 1.85 * err + 0.12 * dErr;' },
        { type: 'remove', line: '  return Math.max(-1.0, Math.min(1.0, raw));' },
        { type: 'add', line: '  const filteredD = lowPassFilter(dErr, 0.18);' },
        { type: 'add', line: '  const raw = 1.42 * err + 0.24 * filteredD;' },
        { type: 'add', line: '  return Math.max(-0.85, Math.min(0.85, raw));' },
        { type: 'context', line: '}' },
      ],
      createdAt: initialTime + 95000,
    },
    {
      id: 'card-seed-cad',
      type: 'cad',
      title: '3D CAD Preview: RA-4000-X Housing',
      summary: 'Parametric CNC aluminum housing derived from circled workbench component.',
      shape: 'actuator',
      dimensionsMm: { x: 84, y: 42, z: 56 },
      material: '6061-T6 Anodized Aluminum',
      massGrams: 194,
      notes: [
        'M3 mounting bosses aligned at 32mm pitch',
        '14-tooth spur pinion clearance verified (+0.35mm)',
      ],
      createdAt: initialTime + 100000,
    },
  ],
  auditLog: [],
};

async function initGenesisAudit(): Promise<void> {
  const genesis = await createChainedAuditEntry(
    {
      id: 'aud-genesis',
      timestamp: initialTime,
      eventType: 'device_paired',
      actorDeviceId: 'workstation-atlas',
      keyFingerprint: '7F4A:91C2:08E4:3B1D',
      targetId: 'mesh-root',
      summary: 'Initialized WireGuard mesh root authority for studio-alpha',
      signature: 'HOST-ROOT-BOOT-ATTESTATION',
      biometricVerified: true,
    },
    GENESIS_HASH,
  );
  workspace.auditLog.push(genesis);
}

// Connected WebSocket clients
const clients = new Set<WebSocket>();
const clientAvatarMap = new Map<WebSocket, string>();

function broadcast(event: string, payload: unknown, exclude?: WebSocket): void {
  const message = JSON.stringify({ event, payload });
  for (const ws of clients) {
    if (ws !== exclude && ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
}

function getHostTelemetry(): HostTelemetry {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const load = os.loadavg()[0] || 0.35;
  const cpuCores = Math.max(1, os.cpus().length);
  const cpuPercent = Math.min(98, Math.max(8, Math.round((load / cpuCores) * 100 + 18)));

  const activeGpu = workspace.missions
    .filter((m) => m.status === 'running')
    .reduce((sum, m) => sum + m.gpuPercent, 0);
  const activeVram = workspace.missions
    .filter((m) => m.status === 'running')
    .reduce((sum, m) => sum + m.vramGb, 0);

  return {
    hostName: 'workstation-atlas',
    meshProtocol: 'WireGuard P2P',
    meshIp: '100.64.12.8',
    cpuPercent,
    ramUsedGb: Number((usedMem / 1024 ** 3).toFixed(1)),
    ramTotalGb: Number((totalMem / 1024 ** 3).toFixed(1)),
    gpuPercent: Math.min(96, Math.max(12, activeGpu)),
    vramUsedGb: Number(Math.min(24, activeVram).toFixed(1)),
    vramTotalGb: 24.0,
    uptimeSeconds: Math.round(os.uptime()),
    connectedPeers: Math.max(1, clients.size) + 2,
    timestamp: Date.now(),
  };
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; data: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  if (match[2].length > 8_000_000) return null;
  return { mimeType: match[1], data: match[2] };
}

async function startServer() {
  await initGenesisAudit();

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // 1. Workspace state
  app.get('/api/workspace/state', (_req, res) => {
    res.json({
      workspace,
      telemetry: getHostTelemetry(),
    });
  });

  // 2. Host telemetry
  app.get('/api/telemetry', (_req, res) => {
    res.json({
      telemetry: getHostTelemetry(),
      missions: workspace.missions,
    });
  });

  // 3. Zero-trust hardware device pairing (ECDSA P-256 public key registration)
  app.post('/api/device/pair', async (req, res) => {
    try {
      const { deviceId, publicKeyJwk, challenge, signatureBase64 } = req.body ?? {};
      if (
        typeof deviceId !== 'string' ||
        deviceId.length < 4 ||
        deviceId.length > 80 ||
        !publicKeyJwk ||
        typeof publicKeyJwk !== 'object' ||
        publicKeyJwk.kty !== 'EC' ||
        publicKeyJwk.crv !== 'P-256' ||
        typeof challenge !== 'string' ||
        typeof signatureBase64 !== 'string'
      ) {
        return res.status(400).json({ error: 'Invalid ECDSA P-256 pairing payload.' });
      }

      const publicKeyObject = crypto.createPublicKey({
        key: publicKeyJwk,
        format: 'jwk',
      });

      const verified = crypto.verify(
        'sha256',
        Buffer.from(challenge, 'utf8'),
        {
          key: publicKeyObject,
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(signatureBase64, 'base64'),
      );

      if (!verified) {
        return res.status(401).json({ error: 'Pairing challenge signature verification failed.' });
      }

      const keyFingerprint = await computeKeyFingerprint(JSON.stringify(publicKeyJwk));
      const record: RegisteredDevice = {
        deviceId,
        keyFingerprint,
        publicKeyObject,
        pairedAt: Date.now(),
      };
      pairedDevices.set(deviceId, record);

      const prevHash = workspace.auditLog[workspace.auditLog.length - 1]?.entryHash ?? GENESIS_HASH;
      const entry = await createChainedAuditEntry(
        {
          id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          eventType: 'device_paired',
          actorDeviceId: deviceId,
          keyFingerprint,
          targetId: 'workstation-atlas',
          summary: `Paired hardware enclave key (${keyFingerprint})`,
          signature: signatureBase64.slice(0, 32),
          biometricVerified: false,
        },
        prevHash,
      );
      workspace.auditLog.push(entry);
      broadcast('audit:appended', entry);

      return res.json({
        paired: true,
        deviceId,
        keyFingerprint,
        pairedAt: record.pairedAt,
        auditEntry: entry,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Device pairing failed.';
      return res.status(500).json({ error: message });
    }
  });

  // 4. Cryptographically signed permission gate decision
  app.post('/api/gates/:id/decision', async (req, res) => {
    try {
      const gateId = req.params.id;
      const {
        deviceId,
        decision,
        payloadText,
        biometricVerified,
        nonce,
        timestamp,
        signatureBase64,
      } = req.body ?? {};

      if (
        typeof deviceId !== 'string' ||
        (decision !== 'approved' && decision !== 'modified' && decision !== 'rolled_back') ||
        typeof payloadText !== 'string' ||
        typeof nonce !== 'string' ||
        typeof timestamp !== 'number' ||
        typeof signatureBase64 !== 'string'
      ) {
        return res.status(400).json({ error: 'Malformed signed gate decision request.' });
      }

      const gate = workspace.gates.find((g) => g.id === gateId);
      if (!gate) {
        return res.status(404).json({ error: 'Permission gate not found.' });
      }

      const device = pairedDevices.get(deviceId);
      if (!device) {
        return res
          .status(401)
          .json({ error: 'Device key is not paired with host workstation. Pair enclave first.' });
      }

      if (usedNonces.has(nonce)) {
        return res.status(409).json({ error: 'Replay detected: signature nonce already consumed.' });
      }

      if (Math.abs(Date.now() - timestamp) > 5 * 60 * 1000) {
        return res.status(400).json({ error: 'Signature timestamp outside allowed clock skew.' });
      }

      if (gate.requiresBiometric && decision !== 'rolled_back' && !biometricVerified) {
        return res
          .status(403)
          .json({ error: 'Biometric step-up authentication is required for this high-risk gate.' });
      }

      const canonical = serializeGateSigningPayload({
        gateId,
        decision,
        payloadText,
        biometricVerified: Boolean(biometricVerified),
        nonce,
        timestamp,
      });

      const validSig = crypto.verify(
        'sha256',
        Buffer.from(canonical, 'utf8'),
        {
          key: device.publicKeyObject,
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(signatureBase64, 'base64'),
      );

      if (!validSig) {
        return res.status(401).json({ error: 'Cryptographic ECDSA signature verification failed.' });
      }

      usedNonces.add(nonce);

      const transition = applyGateTransition(workspace.gates, gateId, decision, {
        modifiedPayload: decision === 'modified' ? payloadText : undefined,
        signaturePreview: `ECDSA:${signatureBase64.slice(0, 14)}`,
        decidedAt: Date.now(),
      });

      if (!transition.changed) {
        return res.status(409).json({ error: transition.reason || 'Invalid gate transition.' });
      }

      workspace.gates = transition.gates;
      const updatedGate = workspace.gates.find((g) => g.id === gateId)!;

      // Update linked mission status when CI push gate is approved/modified
      if (gateId === 'gate-prod-push' && (decision === 'approved' || decision === 'modified')) {
        workspace.missions = workspace.missions.map((m) =>
          m.id === 'mission-ci'
            ? { ...m, status: 'completed', progress: 100, etaSeconds: 0, task: 'Signed release/v3.2 pushed to origin' }
            : m,
        );
        broadcast('missions:updated', workspace.missions);
      }

      const prevHash = workspace.auditLog[workspace.auditLog.length - 1]?.entryHash ?? GENESIS_HASH;
      const eventTypeMap = {
        approved: 'gate_approved',
        modified: 'gate_modified',
        rolled_back: 'gate_rolled_back',
      } as const;
      const typedDecision = decision as keyof typeof eventTypeMap;

      const auditEntry = await createChainedAuditEntry(
        {
          id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          eventType: eventTypeMap[typedDecision],
          actorDeviceId: deviceId,
          keyFingerprint: device.keyFingerprint,
          targetId: gateId,
          summary: `${decision.replace('_', ' ')}: ${gate.title}`,
          signature: signatureBase64.slice(0, 32),
          biometricVerified: Boolean(biometricVerified),
        },
        prevHash,
      );

      workspace.auditLog.push(auditEntry);
      broadcast('gate:updated', updatedGate);
      broadcast('audit:appended', auditEntry);

      return res.json({
        gate: updatedGate,
        auditEntry,
        missions: workspace.missions,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to process gate decision.';
      return res.status(500).json({ error: message });
    }
  });

  // 5. Verify tamper-proof hash-chained session audit log
  app.get('/api/audit/verify', async (_req, res) => {
    const verification = await verifyAuditChain(workspace.auditLog);
    res.json({
      ...verification,
      totalEntries: workspace.auditLog.length,
      latestHash: workspace.auditLog[workspace.auditLog.length - 1]?.entryHash ?? GENESIS_HASH,
    });
  });

  // 6. Jarvis Automatic Session Summarizer & Memory Graph Organizer (Gemini 4 Hydrogen)
  app.post('/api/jarvis/summarize', async (req, res) => {
    try {
      const { imageDataUrl, focusNote, agentName } = req.body ?? {};
      const resolvedAgent =
        typeof agentName === 'string' && agentName.trim() ? agentName.trim().slice(0, 32) : 'Your Agent';
      const ai = getGeminiClient();

      const docContext = workspace.documents
        .map((d) => `[${d.kind.toUpperCase()}] ${d.title} (by ${d.authorName}): ${d.content}`)
        .join('\n\n');

      const strokeSummary = `Active blackboard has ${workspace.strokes.length} strokes by ${
        new Set(workspace.strokes.map((s) => s.authorName)).size
      } collaborators using tools: ${Array.from(new Set(workspace.strokes.map((s) => s.tool))).join(', ') || 'none'}.`;

      const promptText = [
        `You are ${resolvedAgent}, an engineering mission-control agent analyzing a collaborative Blackboard session.`,
        'Organize the session notes, whiteboard annotations, and documents into a crisp structured summary and concept memory graph.',
        'Keep every string concise, factual, and free of markdown fences.',
        focusNote ? `User focus note: ${String(focusNote).slice(0, 400)}` : '',
        `Stroke telemetry: ${strokeSummary}`,
        `Shared Documents:\n${docContext}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
      const parsedImage = imageDataUrl ? parseDataUrlImage(imageDataUrl) : null;
      if (parsedImage) {
        parts.push({ inlineData: parsedImage });
      }
      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              overview: { type: Type.STRING },
              keyDecisions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              actionItems: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    owner: { type: Type.STRING },
                    task: { type: Type.STRING },
                    priority: { type: Type.STRING },
                  },
                  required: ['owner', 'task', 'priority'],
                },
              },
              memoryNodes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    label: { type: Type.STRING },
                    category: { type: Type.STRING },
                  },
                  required: ['id', 'label', 'category'],
                },
              },
              memoryEdges: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    from: { type: Type.STRING },
                    to: { type: Type.STRING },
                    relation: { type: Type.STRING },
                  },
                  required: ['from', 'to', 'relation'],
                },
              },
            },
            required: ['title', 'overview', 'keyDecisions', 'actionItems', 'memoryNodes', 'memoryEdges'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const validCategories = new Set(['concept', 'decision', 'component', 'action']);
      const card: GenerativeCard = {
        id: `card-${Date.now()}`,
        type: 'summary',
        title: parsed.title || 'Blackboard Session Summary',
        overview: parsed.overview || 'Session analyzed and organized.',
        keyDecisions: Array.isArray(parsed.keyDecisions) ? parsed.keyDecisions.slice(0, 5) : [],
        actionItems: Array.isArray(parsed.actionItems)
          ? parsed.actionItems.slice(0, 5).map((item: { owner?: string; task?: string; priority?: string }) => ({
              owner: item.owner || 'Team',
              task: item.task || 'Review updated board state',
              priority: item.priority === 'high' ? 'high' : 'normal',
            }))
          : [],
        memoryNodes: Array.isArray(parsed.memoryNodes)
          ? parsed.memoryNodes.slice(0, 8).map((n: { id?: string; label?: string; category?: string }, i: number) => ({
              id: n.id || `node-${i}`,
              label: n.label || `Concept ${i + 1}`,
              category: validCategories.has(String(n.category))
                ? (n.category as 'concept' | 'decision' | 'component' | 'action')
                : 'concept',
            }))
          : [],
        memoryEdges: Array.isArray(parsed.memoryEdges) ? parsed.memoryEdges.slice(0, 10) : [],
        createdAt: Date.now(),
      };

      workspace.cards = [card, ...workspace.cards].slice(0, 12);
      broadcast('card:created', card);

      return res.json({ card });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Session summarization failed.';
      return res.status(502).json({ error: message });
    }
  });

  // 7. Multimodal Command -> Generative UI Card (Diff / CAD / Telemetry / Summary) + Optional Permission Gate
  app.post('/api/jarvis/command', async (req, res) => {
    try {
      const { prompt, imageDataUrl, mode, agentName } = req.body ?? {};
      const resolvedAgent =
        typeof agentName === 'string' && agentName.trim() ? agentName.trim().slice(0, 32) : 'Your Agent';
      if (typeof prompt !== 'string' || prompt.trim().length < 2) {
        return res.status(400).json({ error: `Please provide a command for ${resolvedAgent}.` });
      }

      const ai = getGeminiClient();
      const trimmedPrompt = prompt.trim().slice(0, 1200);
      const telemetry = getHostTelemetry();

      const systemPrompt = [
        `You are ${resolvedAgent}, a desktop-workstation mission-control AI powering the Blackboard companion app.`,
        'Instead of returning prose paragraphs, choose the best native Generative UI card type for the user request:',
        '- "cad": when the user asks about a circled hardware component, enclosure, mechanical part, actuator, drone, or 3D model.',
        '- "diff": when the user asks for code changes, firmware patches, refactors, or configuration updates.',
        '- "telemetry": when the user asks for host diagnostics, GPU/RAM bottlenecks, or benchmark analysis.',
        '- "summary": when the user asks to organize notes, extract decisions, or map session ideas.',
        'If the user command involves executing a risky desktop/server operation (deploy, terminal command, hardware flash, spending money), set createPermissionGate=true and provide gateTitle, gatePayload, gateRisk ("medium"|"high"|"critical"), and gateRequiresBiometric.',
        `Current host telemetry: CPU ${telemetry.cpuPercent}%, RAM ${telemetry.ramUsedGb}/${telemetry.ramTotalGb} GB, GPU ${telemetry.gpuPercent}%, VRAM ${telemetry.vramUsedGb}/${telemetry.vramTotalGb} GB.`,
        `Active documents: ${workspace.documents.map((d) => d.title).join(', ')}.`,
      ].join('\n');

      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
      const parsedImage = imageDataUrl ? parseDataUrlImage(imageDataUrl) : null;
      if (parsedImage) {
        parts.push({ inlineData: parsedImage });
      }
      parts.push({
        text: `Input mode: ${mode || 'text'}.\nUser command: ${trimmedPrompt}`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              cardType: { type: Type.STRING, description: 'One of: diff, cad, telemetry, summary' },
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              filePath: { type: Type.STRING },
              hunks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    type: { type: Type.STRING, description: 'context, add, or remove' },
                    line: { type: Type.STRING },
                  },
                  required: ['type', 'line'],
                },
              },
              cadShape: { type: Type.STRING, description: 'actuator, enclosure, drone_frame, or sensor_pod' },
              dimX: { type: Type.NUMBER },
              dimY: { type: Type.NUMBER },
              dimZ: { type: Type.NUMBER },
              material: { type: Type.STRING },
              massGrams: { type: Type.NUMBER },
              notes: { type: Type.ARRAY, items: { type: Type.STRING } },
              metrics: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    value: { type: Type.STRING },
                    delta: { type: Type.STRING },
                    status: { type: Type.STRING },
                  },
                  required: ['label', 'value', 'delta', 'status'],
                },
              },
              series: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              keyDecisions: { type: Type.ARRAY, items: { type: Type.STRING } },
              createPermissionGate: { type: Type.BOOLEAN },
              gateTitle: { type: Type.STRING },
              gatePayload: { type: Type.STRING },
              gateRisk: { type: Type.STRING },
              gateRequiresBiometric: { type: Type.BOOLEAN },
            },
            required: ['cardType', 'title', 'summary'],
          },
        },
      });

      const out = JSON.parse((response.text ?? '{}').trim());
      const now = Date.now();
      let card: GenerativeCard;

      if (out.cardType === 'cad') {
        const shapes = new Set(['actuator', 'enclosure', 'drone_frame', 'sensor_pod']);
        card = {
          id: `card-${now}`,
          type: 'cad',
          title: out.title || '3D CAD Component Preview',
          summary: out.summary || 'Parametric geometry synthesized from Blackboard annotation.',
          shape: shapes.has(out.cadShape) ? out.cadShape : 'actuator',
          dimensionsMm: {
            x: Number(out.dimX) > 5 ? Math.round(Number(out.dimX)) : 80,
            y: Number(out.dimY) > 5 ? Math.round(Number(out.dimY)) : 44,
            z: Number(out.dimZ) > 5 ? Math.round(Number(out.dimZ)) : 52,
          },
          material: out.material || '6061-T6 Aluminum',
          massGrams: Number(out.massGrams) > 1 ? Math.round(Number(out.massGrams)) : 185,
          notes: Array.isArray(out.notes) && out.notes.length > 0 ? out.notes.slice(0, 4) : ['Ready for 3D viewfinder inspection'],
          createdAt: now,
        };
      } else if (out.cardType === 'diff') {
        card = {
          id: `card-${now}`,
          type: 'diff',
          title: out.title || 'Generated Code Diff',
          filePath: out.filePath || 'src/controller/update.ts',
          summary: out.summary || 'Proposed patch synthesized from workspace context.',
          hunks:
            Array.isArray(out.hunks) && out.hunks.length > 0
              ? out.hunks.slice(0, 12).map((h: { type?: string; line?: string }) => ({
                  type: h.type === 'add' || h.type === 'remove' ? h.type : 'context',
                  line: String(h.line ?? ''),
                }))
              : [
                  { type: 'context', line: '// Patch ready for review' },
                  { type: 'add', line: 'export const updated = true;' },
                ],
          createdAt: now,
        };
      } else if (out.cardType === 'telemetry') {
        card = {
          id: `card-${now}`,
          type: 'telemetry',
          title: out.title || 'Workstation Resource Analysis',
          summary: out.summary || 'Live telemetry snapshot across active sub-agents.',
          metrics:
            Array.isArray(out.metrics) && out.metrics.length > 0
              ? out.metrics.slice(0, 4).map((m: { label?: string; value?: string; delta?: string; status?: string }) => ({
                  label: m.label || 'Metric',
                  value: m.value || '0%',
                  delta: m.delta || '0%',
                  status: m.status === 'critical' || m.status === 'caution' ? m.status : 'nominal',
                }))
              : [
                  { label: 'GPU Load', value: `${telemetry.gpuPercent}%`, delta: '+4%', status: 'nominal' },
                  { label: 'VRAM', value: `${telemetry.vramUsedGb} GB`, delta: 'of 24 GB', status: 'nominal' },
                ],
          series:
            Array.isArray(out.series) && out.series.length >= 4
              ? out.series.slice(0, 12).map((n: unknown) => Math.max(0, Math.min(100, Number(n) || 40)))
              : [32, 41, 48, 56, 62, 58, 65, 70],
          createdAt: now,
        };
      } else {
        card = {
          id: `card-${now}`,
          type: 'summary',
          title: out.title || `${resolvedAgent} Workspace Synthesis`,
          overview: out.summary || 'Command processed and organized into workspace memory.',
          keyDecisions: Array.isArray(out.keyDecisions) ? out.keyDecisions.slice(0, 4) : [],
          actionItems: [],
          memoryNodes: [
            { id: `node-${now}`, label: (out.title || 'Task').slice(0, 28), category: 'action' },
          ],
          memoryEdges: [],
          createdAt: now,
        };
      }

      workspace.cards = [card, ...workspace.cards].slice(0, 12);
      broadcast('card:created', card);

      let createdGate: PermissionGate | null = null;
      if (out.createPermissionGate && out.gatePayload) {
        const riskSet = new Set(['low', 'medium', 'high', 'critical']);
        createdGate = {
          id: `gate-${now}`,
          title: out.gateTitle || `Approve ${resolvedAgent} Host Action`,
          summary: out.summary || 'Generated from companion command.',
          agentName: resolvedAgent,
          hostMachine: 'workstation-atlas (100.64.12.8)',
          category: 'terminal',
          riskLevel: riskSet.has(out.gateRisk) ? out.gateRisk : 'high',
          requiresBiometric: Boolean(out.gateRequiresBiometric),
          payload: String(out.gatePayload).slice(0, 400),
          createdAt: now,
          status: 'pending',
        };
        workspace.gates = [createdGate, ...workspace.gates];
        broadcast('gate:created', createdGate);
      }

      return res.json({ card, createdGate });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Agent command failed.';
      return res.status(502).json({ error: message });
    }
  });

  // Optional: accept agent turns from non-bridge agents and broadcast agent:message over /ws
  app.post('/api/agent/message', (req, res) => {
    const body = req.body ?? {};
    const content =
      typeof body.content === 'string'
        ? body.content.trim()
        : typeof body.text === 'string'
          ? body.text.trim()
          : '';
    if (!content) {
      return res.status(400).json({ error: 'content (or text) is required.' });
    }
    if (content.length > 8000) {
      return res.status(400).json({ error: 'content exceeds 8000 characters.' });
    }

    const roleRaw = String(body.role ?? 'assistant').toLowerCase();
    const role: GenerativeAgentMessageCard['role'] =
      roleRaw === 'user' || roleRaw === 'system' ? roleRaw : 'assistant';
    const resolvedAgent =
      typeof body.agentName === 'string' && body.agentName.trim()
        ? body.agentName.trim().slice(0, 32)
        : 'Your Agent';
    const now = Date.now();
    const messageId =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim().slice(0, 120)
        : `agent-msg-${now}`;

    const card: GenerativeAgentMessageCard = {
      id: `agent-card-${messageId}`,
      type: 'agent',
      title:
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, 120)
          : role === 'assistant'
            ? `${resolvedAgent} reply`
            : role === 'user'
              ? 'Operator message'
              : 'Agent system note',
      summary: content.length > 140 ? `${content.slice(0, 137)}…` : content,
      role,
      content,
      agentName: resolvedAgent,
      source: 'api',
      bridgeMessageId: messageId,
      createdAt: now,
    };

    workspace.cards = [card, ...workspace.cards].slice(0, 40);
    const messagePayload = {
      id: messageId,
      role,
      content,
      createdAt: now,
    };
    broadcast('agent:message', {
      card,
      message: messagePayload,
      agentName: resolvedAgent,
    });
    broadcast('card:created', card);

    return res.status(201).json({ ok: true, card, message: messagePayload });
  });

  // HTTP + WebSocket Server on single port 3000
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    clients.add(ws);

    // Send initial authoritative snapshot
    ws.send(
      JSON.stringify({
        event: 'workspace:init',
        payload: {
          workspace,
          telemetry: getHostTelemetry(),
        },
      }),
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        const { event, payload } = msg ?? {};
        if (typeof event !== 'string') return;

        switch (event) {
          case 'stroke:add': {
            const stroke = payload as SketchStroke;
            if (!stroke || typeof stroke.id !== 'string' || !Array.isArray(stroke.points)) return;
            workspace.strokes = mergeStrokeIdempotent(workspace.strokes, stroke);
            broadcast('stroke:add', stroke, ws);
            break;
          }
          case 'stroke:remove': {
            const strokeId = String(payload?.id ?? '');
            if (!strokeId) return;
            workspace.strokes = removeStrokeById(workspace.strokes, strokeId);
            broadcast('stroke:remove', { id: strokeId }, ws);
            break;
          }
          case 'strokes:clear': {
            workspace.strokes = [];
            broadcast('strokes:clear', {}, ws);
            break;
          }
          case 'backdrop:set': {
            const url = typeof payload?.backdropUrl === 'string' ? payload.backdropUrl : null;
            // Allow only local app asset URLs or validated image data URLs
            if (
              url === null ||
              url.startsWith('/src/assets/images/') ||
              parseDataUrlImage(url) !== null
            ) {
              workspace.backdropUrl = url;
              broadcast('backdrop:set', { backdropUrl: url }, ws);
            }
            break;
          }
          case 'doc:upsert': {
            const doc = payload as SharedDocument;
            if (!doc || typeof doc.id !== 'string' || typeof doc.title !== 'string') return;
            workspace.documents = upsertDocumentLww(workspace.documents, {
              ...doc,
              title: doc.title.slice(0, 120),
              content: String(doc.content ?? '').slice(0, 4000),
              updatedAt: Number(doc.updatedAt) || Date.now(),
            });
            broadcast('doc:upsert', doc, ws);
            break;
          }
          case 'avatar:upsert': {
            const avatar = payload as AvatarUser;
            if (!avatar || typeof avatar.id !== 'string') return;
            clientAvatarMap.set(ws, avatar.id);
            workspace.avatars = upsertAvatarClamped(workspace.avatars, avatar);
            broadcast('avatar:upsert', avatar, ws);
            break;
          }
          default:
            break;
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      const avatarId = clientAvatarMap.get(ws);
      if (avatarId) {
        clientAvatarMap.delete(ws);
        // Only remove dynamic peer avatars, keep seeded studio collaborators
        if (!avatarId.startsWith('avatar-')) {
          workspace.avatars = workspace.avatars.filter((a) => a.id !== avatarId);
          broadcast('avatar:remove', { id: avatarId });
        }
      }
    });
  });

  // Mount Vite middleware in development or static dist in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Blackboard server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Blackboard server:', err);
  process.exit(1);
});
