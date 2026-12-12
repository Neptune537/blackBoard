import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
import {
  appendTicketComment,
  nextTicketKeyForProject,
  normalizeProjectKey,
  upsertTicket,
} from './src/utils/ticketLogic';
import {
  extractBearerToken,
  hashOperatorSecret,
  normalizeInboundAgentTurn,
  signBridgeSessionToken,
  StreamTicketStore,
  verifyBridgeSessionToken,
  verifyEnvToken,
  verifyOperatorSecret,
  type OperatorCredentialHash,
  type SignedSessionClaims,
  type StoredBridgeMessage,
  type StoredBridgeSession,
} from './src/utils/bridgeServerCore';
import {
  loadPersistedSnapshot,
  savePersistedSnapshot,
} from './src/utils/workspacePersistence';
import {
  buildHonestHostTelemetry,
  type PushedHostTelemetry,
} from './src/utils/hostTelemetry';
import {
  OfficeLiveClient,
  ingestTurnToHerdrRow,
  resolveOfficeUrlFromEnv,
} from './src/utils/officeLive';
import { filterDisclosedText } from './src/utils/locationDisclosure';
import type {
  AuditLogEntry,
  AvatarUser,
  GenerativeAgentMessageCard,
  GenerativeCard,
  HostTelemetry,
  PermissionGate,
  Project,
  SharedDocument,
  SketchStroke,
  SubAgentMission,
  TicketComment,
  TicketKind,
  TicketPriority,
  TicketStatus,
  UnifiedFeedEvent,
  WorkItem,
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

// Built-in bridge auth signing secret (env override or ephemeral 32-byte key)
const SESSION_SIGNING_KEY = process.env.SESSION_SIGNING_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.SESSION_SIGNING_SECRET.trim()).digest()
  : crypto.randomBytes(32);

// Confined disk persistence directory (DATA_DIR or ./data)
const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');

const bridgeSessions = new Map<string, StoredBridgeSession>();
const streamTickets = new StreamTicketStore();
let operatorCredential: OperatorCredentialHash | null = null;
let pushedTelemetry: PushedHostTelemetry | null = null;
const officeLive = new OfficeLiveClient(resolveOfficeUrlFromEnv());
let officeHolodeckSseAbort: AbortController | null = null;

// Authoritative workspace state
const initialTime = Date.now() - 1000 * 60 * 14;

const workspace: WorkspaceState = {
  roomId: 'studio-alpha',
  projects: [
    {
      id: 'proj-robo',
      key: 'ROBO',
      name: 'Actuator & Motor Control',
      description: 'RA-4000-X rotary actuator firmware, STM32F407 PID loops, and CNC housing tolerances.',
      repoRef: 'carousel/actuator-firmware',
      defaultBranch: 'main',
      leadName: 'Maya Chen',
      createdAt: initialTime,
    },
    {
      id: 'proj-mesh',
      key: 'MESH',
      name: 'WireGuard Companion & Enclave',
      description: 'Peer-to-peer mesh sync, offline IndexedDB command replay, and Web Crypto P-256 signing.',
      repoRef: 'carousel/blackboard-mesh',
      defaultBranch: 'main',
      leadName: 'Liam Patel',
      createdAt: initialTime + 1000,
    },
    {
      id: 'proj-offc',
      key: 'OFFC',
      name: 'Office Live Agent Bridge',
      description: 'Rust studio_website_agent_bridge (:8787) + Office Live (:8899) GIS auth and session inbox.',
      repoRef: 'carousel/studio-agent-bridge',
      defaultBranch: 'main',
      leadName: 'You (Operator)',
      createdAt: initialTime + 2000,
    },
  ],
  tickets: [
    {
      id: 'tkt-robo-101',
      number: 101,
      key: 'ROBO-101',
      projectId: 'proj-robo',
      title: 'Clamp STM32 PID output duty cycle to ±85% before release/v3.2 push',
      description:
        'Thermal bench test showed overshoot on servo headers 1–6 during full-load torque reversal. Clamp PWM output duty cycle and route the signed git push through a biometric permission gate.',
      kind: 'bug',
      status: 'in_review',
      priority: 'p0',
      assignee: 'Maya Chen',
      labels: ['firmware', 'thermal', 'stm32'],
      branchOrPr: 'PR #418 · release/v3.2-actuator-pid',
      linkedGateId: 'gate-prod-push',
      comments: [
        {
          id: 'c-robo-101-1',
          author: 'Maya Chen',
          role: 'human',
          body: 'Circled the RA-4000-X coupling on the Blackboard and attached the CAN-Bus torque spec.',
          createdAt: initialTime + 18000,
        },
        {
          id: 'c-robo-101-2',
          author: 'Firmware-CI Agent',
          role: 'agent',
          body: 'Unit bench tests pass with ±85% clamp. Queued signed push gate (gate-prod-push) awaiting biometric confirmation.',
          createdAt: initialTime + 64000,
        },
      ],
      createdAt: initialTime + 5000,
      updatedAt: initialTime + 64000,
      source: 'demo',
    },
    {
      id: 'tkt-robo-102',
      number: 102,
      key: 'ROBO-102',
      projectId: 'proj-robo',
      title: 'Run thermal FEA stress mesh on RA-4000-X CNC aluminum housing',
      description:
        'Verify 2.4mm flange clearance and thermal dissipation on 6061-T6 housing revision 3 prior to milling.',
      kind: 'agent_run',
      status: 'in_progress',
      priority: 'p1',
      assignee: 'FEA-Solver Agent',
      labels: ['cad', 'fea', 'hardware'],
      branchOrPr: 'ra4000x_rev3.step',
      linkedGateId: 'gate-cloud-gpu',
      comments: [
        {
          id: 'c-robo-102-1',
          author: 'CAD-Synthesizer',
          role: 'agent',
          body: 'Generated parametric STEP housing preview; waiting on 4x H100 batch budget approval ($14.50 cap).',
          createdAt: initialTime + 50000,
        },
      ],
      createdAt: initialTime + 12000,
      updatedAt: initialTime + 50000,
      source: 'demo',
    },
    {
      id: 'tkt-robo-103',
      number: 103,
      key: 'ROBO-103',
      projectId: 'proj-robo',
      title: 'Flash bootloader signing cert onto ROBO-CTRL v3.1 board',
      description:
        'Requires hardware signing vault unseal via biometric step-up signature before flashing connected controller.',
      kind: 'task',
      status: 'blocked',
      priority: 'p0',
      assignee: 'You (Operator)',
      labels: ['security', 'bootloader'],
      linkedGateId: 'gate-vault-unlock',
      comments: [],
      createdAt: initialTime + 25000,
      updatedAt: initialTime + 25000,
      source: 'demo',
    },
    {
      id: 'tkt-mesh-101',
      number: 101,
      key: 'MESH-101',
      projectId: 'proj-mesh',
      title: 'Benchmark offline IndexedDB voice queue replay latency on reconnect',
      description:
        'Verify FIFO ordering and idempotent deduplication when reconnecting after elevator-mode signal drops.',
      kind: 'feature',
      status: 'in_progress',
      priority: 'p1',
      assignee: 'Liam Patel',
      labels: ['mesh', 'local-first', 'indexeddb'],
      branchOrPr: 'PR #209 · feat/elevator-queue-metrics',
      comments: [
        {
          id: 'c-mesh-101-1',
          author: 'Liam Patel',
          role: 'human',
          body: 'Added WireGuard mesh architecture doc to Blackboard shared docs.',
          createdAt: initialTime + 46000,
        },
      ],
      createdAt: initialTime + 15000,
      updatedAt: initialTime + 46000,
      source: 'demo',
    },
    {
      id: 'tkt-mesh-102',
      number: 102,
      key: 'MESH-102',
      projectId: 'proj-mesh',
      title: 'Verify SHA-256 hash-chained audit ledger across keypair rotation',
      description:
        'Ensure rotating browser ECDSA P-256 keys preserves unbroken hash linkage and re-pairs cleanly.',
      kind: 'task',
      status: 'done',
      priority: 'p2',
      assignee: 'Liam Patel',
      labels: ['enclave', 'audit'],
      branchOrPr: 'merged · main@8c2a1f',
      comments: [],
      createdAt: initialTime + 8000,
      updatedAt: initialTime + 35000,
      source: 'demo',
    },
    {
      id: 'tkt-offc-101',
      number: 101,
      key: 'OFFC-101',
      projectId: 'proj-offc',
      title: 'Wire Google GIS id_token exchange into Office Live (:8899) sessions',
      description:
        'Validate POST /v1/auth/google -> in-memory Bearer session_token -> POST /v1/sessions -> message round-trip via studio_website_agent_bridge (:8787).',
      kind: 'feature',
      status: 'in_review',
      priority: 'p0',
      assignee: 'You (Operator)',
      labels: ['bridge', 'oauth', 'office-live'],
      branchOrPr: 'branch: feat/gis-bridge-sessions',
      comments: [
        {
          id: 'c-offc-101-1',
          author: 'You (Operator)',
          role: 'human',
          body: 'Local bridge is up on :8787 with kuroshio-pair-v1 token; verify CORS origin and GIS button flow.',
          createdAt: initialTime + 80000,
        },
      ],
      createdAt: initialTime + 20000,
      updatedAt: initialTime + 80000,
      source: 'demo',
    },
    {
      id: 'tkt-offc-102',
      number: 102,
      key: 'OFFC-102',
      projectId: 'proj-offc',
      title: 'Expose unified project-scoped event feed (/v1/feed) from Office Live bridge',
      description:
        'Stream work item updates, agent session cards, approval gates, and host telemetry over one normalized WebSocket/SSE feed.',
      kind: 'feature',
      status: 'triage',
      priority: 'p1',
      assignee: 'Unassigned',
      labels: ['feed', 'websocket', 'multi-project'],
      comments: [],
      createdAt: initialTime + 40000,
      updatedAt: initialTime + 40000,
      source: 'demo',
    },
  ],
  feedEvents: [
    {
      id: 'feed-seed-1',
      stream: 'tickets',
      eventType: 'ticket.updated',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      actor: 'Firmware-CI Agent',
      summary: 'Moved ROBO-101 to In Review and linked permission gate gate-prod-push.',
      timestamp: initialTime + 64000,
      source: 'demo',
    },
    {
      id: 'feed-seed-2',
      stream: 'gates',
      eventType: 'gate.requested',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-103',
      actor: 'Enclave-Bridge',
      summary: 'Requested biometric approval to unlock hardware signing vault.',
      timestamp: initialTime + 70000,
      source: 'demo',
    },
    {
      id: 'feed-seed-3',
      stream: 'agent_inbox',
      eventType: 'bridge.ready',
      projectId: 'proj-offc',
      ticketKey: 'OFFC-101',
      actor: 'You (Operator)',
      summary: 'Built-in /v1 bridge ready; connect GIS or Cursor turn adapter for live ticks.',
      timestamp: initialTime + 80000,
      source: 'demo',
    },
  ],
  backdropUrl: '/src/assets/images/sample_pcb_bench_1796512656846.jpg',
  strokes: [
    {
      id: 'seed-stroke-1',
      projectId: 'proj-robo',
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
      projectId: 'proj-robo',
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
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      title: 'RA-4000-X Rotary Actuator Spec',
      kind: 'spec',
      content:
        'Target torque: 4.8 Nm continuous at 12V. STM32F407 controller routes CAN bus telemetry over 1 Mbps interface. Verify heatsink clearance around servo headers 1–6 before CNC export.',
      authorName: 'Maya Chen',
      updatedAt: initialTime + 20000,
      tags: ['Hardware', 'Actuator', 'CAN-Bus'],
      source: 'demo',
    },
    {
      id: 'doc-mesh-notes',
      projectId: 'proj-mesh',
      ticketKey: 'MESH-101',
      title: 'WireGuard Mesh Sync Architecture',
      kind: 'note',
      content:
        'Companion client connects over encrypted peer-to-peer mesh (live peer when paired) with zero public ports exposed. Offline voice and sketch commands persist in local IndexedDB queue until signal returns.',
      authorName: 'Liam Patel',
      updatedAt: initialTime + 45000,
      tags: ['Mesh', 'Local-First', 'Sync'],
      source: 'demo',
    },
    {
      id: 'doc-firmware-patch',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      title: 'PID Loop Damping Patch',
      kind: 'code',
      content:
        'const KP = 1.42;\nconst KI = 0.08;\nconst KD = 0.24;\n// Clamp output duty cycle to prevent thermal overshoot\nexport function computePwm(err: number, dErr: number) {\n  return Math.max(-0.85, Math.min(0.85, KP * err + KD * dErr));\n}',
      authorName: 'Personal Agent',
      updatedAt: initialTime + 70000,
      tags: ['Firmware', 'Control'],
      source: 'demo',
    },
  ],
  avatars: [
    {
      id: 'avatar-jarvis',
      name: 'Levi',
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
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      title: 'Push STM32 firmware to release/v3.2',
      summary:
        'Sub-agent verified unit benches and wants to push signed PID damping commit to production hardware branch.',
      agentName: 'Firmware-CI Agent',
      hostMachine: 'blackboard-host',
      category: 'git_push',
      riskLevel: 'high',
      requiresBiometric: true,
      payload: 'git push --signed origin release/v3.2-actuator-pid',
      createdAt: Date.now() - 1000 * 60 * 4,
      status: 'pending',
      execution: 'n/a',
      source: 'demo',
    },
    {
      id: 'gate-cloud-gpu',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-102',
      title: 'Provision 4x H100 finite-element batch',
      summary:
        'Run thermal & stress simulation on circled RA-4000-X aluminum housing mesh before milling.',
      agentName: 'FEA-Solver Agent',
      hostMachine: 'blackboard-host',
      category: 'cloud_spend',
      riskLevel: 'medium',
      requiresBiometric: false,
      payload: 'modal run fea_thermal.py --mesh ra4000x_rev3.step --budget-cap 14.50',
      estimatedCost: '$14.50 max cap',
      createdAt: Date.now() - 1000 * 60 * 2,
      status: 'pending',
      execution: 'n/a',
      source: 'demo',
    },
    {
      id: 'gate-vault-unlock',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-103',
      title: 'Unlock Hardware Signing Vault',
      summary:
        'Decrypt bootloader signing certificate for flashing the connected ROBO-CTRL v3.1 controller board.',
      agentName: 'Enclave-Bridge',
      hostMachine: 'blackboard-host',
      category: 'vault_unlock',
      riskLevel: 'critical',
      requiresBiometric: true,
      payload: 'vault unseal --key-slot=enclave-0 --scope=bootloader-sign --ttl=300s',
      createdAt: Date.now() - 1000 * 45,
      status: 'pending',
      execution: 'n/a',
      source: 'demo',
    },
  ],
  missions: [
    {
      id: 'mission-cad',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-102',
      name: 'CAD-Synthesizer',
      task: 'Generating STEP flange tolerances for RA-4000-X',
      status: 'running',
      progress: 74,
      etaSeconds: 42,
      gpuPercent: 62,
      vramGb: 11.4,
      hostNode: 'atlas-gpu-0',
      source: 'demo',
    },
    {
      id: 'mission-ci',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      name: 'Firmware-CI Agent',
      task: 'Waiting on signed approval for release/v3.2 push',
      status: 'awaiting_gate',
      progress: 92,
      etaSeconds: 15,
      gpuPercent: 8,
      vramGb: 1.2,
      hostNode: 'atlas-cpu-2',
      source: 'demo',
    },
    {
      id: 'mission-memory',
      projectId: 'proj-offc',
      ticketKey: 'OFFC-102',
      name: 'Memory-Graph Indexer',
      task: 'Clustering multi-project tickets & blackboard specs into feed graph',
      status: 'running',
      progress: 48,
      etaSeconds: 68,
      gpuPercent: 24,
      vramGb: 4.8,
      hostNode: 'atlas-gpu-1',
      source: 'demo',
    },
  ],
  cards: [
    {
      id: 'card-seed-summary',
      seedSource: 'demo',
      projectId: 'proj-robo',
      ticketKey: 'ROBO-101',
      type: 'summary',
      title: 'Session Digest: Actuator & Mesh Sync',
      overview:
        'Team annotated the RA-4000-X actuator coupling and ROBO-CTRL v3.1 MCU routing. Your agent extracted firmware damping changes and queued thermal FEA verification.',
      keyDecisions: [
        'Clamp PID output duty cycle to ±85% to protect servo headers 1–6.',
        'Maintain zero open public ports using WireGuard mesh (live peer when paired).',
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
      seedSource: 'demo',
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
      seedSource: 'demo',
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

// Connected WebSocket & SSE clients
const clients = new Set<WebSocket>();
const clientAvatarMap = new Map<WebSocket, string>();
const feedSseClients = new Set<{ res: express.Response; projectId: string }>();
const sessionSseClients = new Map<string, Set<express.Response>>();

let persistTimer: NodeJS.Timeout | null = null;
function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      savePersistedSnapshot(DATA_DIR, {
        workspace,
        bridgeSessions: Array.from(bridgeSessions.values()),
        operatorCredential,
      });
    } catch (err) {
      console.error('Failed to persist Blackboard snapshot:', err);
    }
  }, 250);
}

function hydrateFromDisk(): void {
  const loaded = loadPersistedSnapshot(DATA_DIR);
  if (!loaded) return;
  const w = loaded.workspace;
  if (Array.isArray(w.projects) && w.projects.length > 0) workspace.projects = w.projects;
  if (Array.isArray(w.tickets)) workspace.tickets = w.tickets;
  if (Array.isArray(w.feedEvents)) workspace.feedEvents = w.feedEvents;
  if (Array.isArray(w.strokes)) workspace.strokes = w.strokes;
  if (Array.isArray(w.documents)) workspace.documents = w.documents;
  if (Array.isArray(w.gates)) workspace.gates = w.gates;
  if (Array.isArray(w.missions)) workspace.missions = w.missions;
  if (Array.isArray(w.cards)) workspace.cards = w.cards;
  if (Array.isArray(w.auditLog) && w.auditLog.length > 0) workspace.auditLog = w.auditLog;
  if (typeof w.backdropUrl === 'string' || w.backdropUrl === null) {
    workspace.backdropUrl = w.backdropUrl;
  }
  bridgeSessions.clear();
  for (const sess of loaded.bridgeSessions) {
    if (sess && typeof sess.session_id === 'string') {
      bridgeSessions.set(sess.session_id, sess);
    }
  }
  operatorCredential = loaded.operatorCredential;
}

function writeSseFrame(res: express.Response, eventName: string, data: unknown): void {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore closed client stream
  }
}

function broadcastFeedSse(eventName: string, payload: unknown, projectId?: string): void {
  for (const sub of feedSseClients) {
    if (!projectId || sub.projectId === 'all' || sub.projectId === projectId) {
      writeSseFrame(sub.res, eventName, payload);
    }
  }
}

function broadcastSessionSse(sessionId: string, eventName: string, payload: unknown): void {
  const subs = sessionSseClients.get(sessionId);
  if (!subs) return;
  for (const res of subs) {
    writeSseFrame(res, eventName, payload);
  }
}

function broadcast(event: string, payload: unknown, exclude?: WebSocket): void {
  const message = JSON.stringify({ event, payload });
  for (const ws of clients) {
    if (ws !== exclude && ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
}

function getHostTelemetry(): HostTelemetry {
  return buildHonestHostTelemetry({
    pushed: pushedTelemetry,
    connectedPeers: clients.size + feedSseClients.size,
    officeLive: officeLive.isPaired(),
  });
}

function startOfficeHolodeckSseBridge(
  onOfficeEvent: (eventName: string, payload: unknown) => void,
): void {
  if (officeHolodeckSseAbort) return;
  const enabled = process.env.KUROSHIO_HOLODECK_OFFICE_SYNC !== '0';
  if (!enabled) return;

  const run = async () => {
    for (;;) {
      try {
        await officeLive.ensurePaired();
        if (!officeLive.bearer) {
          await new Promise((r) => setTimeout(r, 15_000));
          continue;
        }
        const controller = new AbortController();
        officeHolodeckSseAbort = controller;
        const url = `${officeLive.officeUrl}/api/herdr/stream`;
        const res = await fetch(url, {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${officeLive.bearer}`,
          },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          await new Promise((r) => setTimeout(r, 10_000));
          continue;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() || '';
          for (const chunk of chunks) {
            const lines = chunk.split('\n');
            let eventName = 'message';
            let data = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (!data) continue;
            let payload: unknown = data;
            try {
              payload = JSON.parse(data);
            } catch {
              // keep raw
            }
            officeLive.recordHolodeckSse(eventName, payload);
            onOfficeEvent(eventName, payload);
          }
        }
      } catch {
        officeHolodeckSseAbort = null;
        await new Promise((r) => setTimeout(r, 12_000));
      }
    }
  };
  void run();
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; data: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  if (match[2].length > 8_000_000) return null;
  return { mimeType: match[1], data: match[2] };
}

function authenticateBridgeRequest(req: express.Request): SignedSessionClaims | null {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) return null;
  const claims = verifyBridgeSessionToken(token, SESSION_SIGNING_KEY);
  if (claims) return claims;
  // Also allow headless CLI/Cursor adapters using AGENT_INGEST_TOKEN or claimed operator passcode
  if (
    verifyEnvToken(token, process.env.AGENT_INGEST_TOKEN) ||
    verifyOperatorSecret(token, operatorCredential)
  ) {
    return {
      sub: 'operator-adapter',
      email: 'adapter@blackboard.local',
      name: 'Agent Adapter',
      authMethod: 'operator',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
  }
  return null;
}

async function startServer() {
  hydrateFromDisk();
  if (workspace.auditLog.length === 0) {
    await initGenesisAudit();
    schedulePersist();
  }

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Optional explicit CORS support ONLY for explicitly allowed origins (never wildcard on auth routes)
  const allowedCorsOrigins = new Set(
    (process.env.BRIDGE_CORS_ORIGIN || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  app.use('/v1', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedCorsOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
    return next();
  });

  function appendFeedEvent(
    event: Omit<UnifiedFeedEvent, 'id' | 'timestamp'> & { id?: string },
  ): UnifiedFeedEvent {
    const entry: UnifiedFeedEvent = {
      ...event,
      source: event.source ?? 'live',
      id: event.id || `feed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
    };
    workspace.feedEvents = [entry, ...workspace.feedEvents.filter((e) => e.id !== entry.id)].slice(
      0,
      80,
    );
    broadcast('feed:appended', entry);
    broadcastFeedSse('feed', entry, entry.projectId);
    schedulePersist();
    return entry;
  }

  // 1. Workspace state
  app.get('/api/workspace/state', (_req, res) => {
    res.json({
      workspace,
      telemetry: getHostTelemetry(),
    });
  });

  // 1b. Unified multi-project feed (REST snapshot of normalized event streams)
  app.get('/api/feed', (req, res) => {
    const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : 'all';
    const events =
      projectId && projectId !== 'all'
        ? workspace.feedEvents.filter((e) => e.projectId === projectId)
        : workspace.feedEvents;
    res.json({
      projectId,
      streams: ['tickets', 'agent_inbox', 'gates', 'telemetry', 'canvas', 'presence'],
      events,
      telemetry: getHostTelemetry(),
    });
  });

  // 1b-sse. Live Server-Sent Events stream for unified feed, missions, and telemetry
  app.get('/api/feed/stream', (req, res) => {
    const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : 'all';
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sub = { res, projectId };
    feedSseClients.add(sub);

    const scopedEvents =
      projectId !== 'all'
        ? workspace.feedEvents.filter((e) => e.projectId === projectId)
        : workspace.feedEvents;

    writeSseFrame(res, 'snapshot', {
      events: scopedEvents.slice(0, 40),
      missions: workspace.missions,
      telemetry: getHostTelemetry(),
    });

    const keepalive = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepalive);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepalive);
      feedSseClients.delete(sub);
    });
  });

  // 1b-missions. Clear demo seeds (missions, feed, tickets, gates, cards, docs) — live SoT remains
  app.post('/api/missions/clear-demo', (_req, res) => {
    workspace.missions = workspace.missions.filter((m) => m.source === 'live');
    workspace.feedEvents = workspace.feedEvents.filter((e) => e.source !== 'demo');
    workspace.tickets = workspace.tickets.filter((t) => t.source !== 'demo');
    workspace.gates = workspace.gates.filter((g) => g.source !== 'demo');
    workspace.documents = workspace.documents.filter((d) => d.source !== 'demo');
    workspace.cards = workspace.cards.filter((c) => {
      const seed = (c as { seedSource?: string }).seedSource;
      return seed !== 'demo';
    });
    broadcast('missions:updated', workspace.missions);
    broadcast('tickets:updated', workspace.tickets);
    broadcast('gate:updated', workspace.gates);
    broadcast('docs:updated', workspace.documents);
    broadcast('cards:updated', workspace.cards);
    broadcastFeedSse('missions', workspace.missions);
    schedulePersist();
    res.json({
      missions: workspace.missions,
      feedEvents: workspace.feedEvents,
      tickets: workspace.tickets,
      gates: workspace.gates,
      documents: workspace.documents,
      cards: workspace.cards,
    });
  });

  // Office Live status / Levi / Focus / PTT / walls / TLS (soft-fail when Office down)
  app.get('/api/office/status', async (_req, res) => {
    try {
      const snap = await officeLive.snapshot();
      res.json({
        ...snap,
        telemetry: getHostTelemetry(),
        holodeckEvents: officeLive.holodeckEvents.slice(0, 10),
      });
    } catch (err) {
      res.status(200).json({
        officeUrl: officeLive.officeUrl,
        reachable: false,
        paired: false,
        workforce: [],
        presence: [],
        liveBadge: 'LOCAL | pair for live',
        statusLine: 'Office soft-fail',
        error: err instanceof Error ? err.message : 'Office status failed',
        telemetry: getHostTelemetry(),
      });
    }
  });

  app.post('/api/office/ensure-paired', async (_req, res) => {
    const pair = await officeLive.ensurePaired();
    res.json(pair);
  });

  app.post('/api/office/levi', async (req, res) => {
    const open = Boolean(req.body?.open ?? true);
    const text =
      typeof req.body?.text === 'string' && req.body.text.trim()
        ? req.body.text.trim().slice(0, 500)
        : open
          ? 'BlackBoard opened 1:1 Meeting with Levi.'
          : 'BlackBoard closed 1:1 Meeting with Levi.';
    const result = await officeLive.sendDirective(text, 'levi');
    res.json({ ...result, open });
  });

  app.post('/api/office/focus', async (req, res) => {
    const armed = Boolean(req.body?.armed);
    const result = await officeLive.setFocusMode(armed);
    res.json(result);
  });

  app.post('/api/office/ptt', async (req, res) => {
    const armed = Boolean(req.body?.armed ?? true);
    const result = await officeLive.setPtt(armed);
    res.json(result);
  });

  app.get('/api/office/workforce', async (_req, res) => {
    const workforce = await officeLive.getWorkforce();
    res.json({ agents: workforce, live: officeLive.isPaired() });
  });

  app.get('/api/office/presence', async (_req, res) => {
    const presence = await officeLive.getPresence();
    res.json({ agents: presence, live: officeLive.isPaired() });
  });

  app.get('/api/office/surfaces', async (_req, res) => {
    const surfaces = await officeLive.getSurfaces();
    res.json(surfaces);
  });

  app.get('/api/office/tls', async (_req, res) => {
    const detail = await officeLive.probeTls();
    res.json({ detail, paired: officeLive.isPaired() });
  });

  app.get('/api/office/walls/:kind.png', async (req, res) => {
    const kind = req.params.kind === 'ideas' ? 'ideas' : 'planning';
    const path =
      kind === 'ideas' ? '/api/ideas/wall.png' : '/api/blackboard/wall.png';
    try {
      await officeLive.ensurePaired();
      const headers: Record<string, string> = { Accept: 'image/png' };
      if (officeLive.bearer) headers.Authorization = `Bearer ${officeLive.bearer}`;
      const upstream = await fetch(`${officeLive.officeUrl}${path}`, { headers });
      if (!upstream.ok) {
        return res.status(upstream.status || 502).json({
          error: 'Office wall PNG unavailable (soft-fail).',
          live: false,
        });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buf);
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Wall proxy failed',
        live: false,
      });
    }
  });

  // =========================================================================
  // Built-in Same-Origin studio_website_agent_bridge v1 Contract (/v1/*)
  // Enables full auth, sessions, SSE streaming, and Cursor/cloud turn ingest
  // both locally AND when BlackBoard is hosted remotely (zero localhost break).
  // =========================================================================
  let firebaseAppletConfig: {
    projectId?: string;
    apiKey?: string;
    oAuthClientId?: string;
  } | null = null;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      firebaseAppletConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {
    firebaseAppletConfig = null;
  }

  const buildBridgeConfigPayload = () => ({
    status: 'ok',
    mode: 'builtin',
    google_client_id:
      process.env.GOOGLE_CLIENT_ID?.trim() ||
      process.env.VITE_GOOGLE_CLIENT_ID?.trim() ||
      firebaseAppletConfig?.oAuthClientId?.trim() ||
      '',
    firebase_auth_supported: Boolean(firebaseAppletConfig?.projectId && firebaseAppletConfig?.apiKey),
    firebase_project_id: firebaseAppletConfig?.projectId || '',
    agent_name: process.env.AGENT_NAME?.trim() || '',
    sse_supported: true,
    operator_claimed: Boolean(operatorCredential || process.env.AGENT_INGEST_TOKEN?.trim()),
    env_ingest_token_configured: Boolean(process.env.AGENT_INGEST_TOKEN?.trim()),
    ingest_endpoint: '/v1/ingest/turn',
    persistence: 'disk-json',
    office_url: officeLive.officeUrl,
    office_paired: officeLive.isPaired(),
    user_pair_token_required: false,
    office_bind_mode: 'operator_loopback_auto_pair',
    human_auth: 'google_gis',
  });

  app.get('/health', (_req, res) => res.json(buildBridgeConfigPayload()));
  app.get('/v1/config', (_req, res) => res.json(buildBridgeConfigPayload()));
  app.get('/v1/auth/config', (_req, res) => res.json(buildBridgeConfigPayload()));
  app.get('/v1/auth/google/config', (_req, res) => res.json(buildBridgeConfigPayload()));

  app.get('/v1/auth/bootstrap-status', (_req, res) => {
    res.json({
      envTokenConfigured: Boolean(process.env.AGENT_INGEST_TOKEN?.trim()),
      operatorClaimed: Boolean(operatorCredential),
      googleClientConfigured: Boolean(
        process.env.GOOGLE_CLIENT_ID?.trim() || process.env.VITE_GOOGLE_CLIENT_ID?.trim(),
      ),
    });
  });

  // First-run operator claim (scrypt hashed; locked once claimed or when AGENT_INGEST_TOKEN is set)
  app.post('/v1/auth/claim-operator', (req, res) => {
    if (process.env.AGENT_INGEST_TOKEN?.trim()) {
      return res.status(409).json({
        error: 'AGENT_INGEST_TOKEN is configured in server environment. Sign in using that token.',
      });
    }
    if (operatorCredential) {
      return res.status(409).json({
        error: 'Operator passcode is already claimed. Sign in via POST /v1/auth/token.',
      });
    }
    const { passcode, email, name } = req.body ?? {};
    if (typeof passcode !== 'string' || passcode.trim().length < 8) {
      return res
        .status(400)
        .json({ error: 'Choose an operator ingest token/passcode of at least 8 characters.' });
    }
    try {
      operatorCredential = hashOperatorSecret(passcode);
      schedulePersist();
      const opEmail =
        typeof email === 'string' && email.trim() ? email.trim().slice(0, 80) : 'operator@blackboard.local';
      const opName =
        typeof name === 'string' && name.trim() ? name.trim().slice(0, 48) : 'Operator (Built-in Bridge)';
      const signed = signBridgeSessionToken(
        { sub: 'operator-primary', email: opEmail, name: opName, authMethod: 'operator' },
        SESSION_SIGNING_KEY,
      );
      return res.status(201).json({
        session_token: signed.token,
        expires_at: signed.expiresAt,
        user: { sub: 'operator-primary', email: opEmail, name: opName },
        auth_method: 'operator',
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Claim failed.' });
    }
  });

  // Exchange operator passcode / AGENT_INGEST_TOKEN for an in-memory Bearer session_token
  app.post('/v1/auth/token', (req, res) => {
    const candidate =
      typeof req.body?.passcode === 'string'
        ? req.body.passcode
        : typeof req.body?.token === 'string'
          ? req.body.token
          : '';
    const matchesEnv = verifyEnvToken(candidate, process.env.AGENT_INGEST_TOKEN);
    const matchesClaim = !process.env.AGENT_INGEST_TOKEN?.trim() && verifyOperatorSecret(candidate, operatorCredential);
    if (!matchesEnv && !matchesClaim) {
      return res.status(401).json({ error: 'Invalid operator passcode or ingest token.' });
    }
    const signed = signBridgeSessionToken(
      {
        sub: 'operator-primary',
        email: 'operator@blackboard.local',
        name: 'Operator (Built-in Bridge)',
        authMethod: 'operator',
      },
      SESSION_SIGNING_KEY,
    );
    return res.json({
      session_token: signed.token,
      expires_at: signed.expiresAt,
      user: {
        sub: 'operator-primary',
        email: 'operator@blackboard.local',
        name: 'Operator (Built-in Bridge)',
      },
      auth_method: 'operator',
    });
  });

  // Real Google GIS id_token verification via Google's tokeninfo endpoint
  app.post('/v1/auth/google', async (req, res) => {
    try {
      const idToken = typeof req.body?.id_token === 'string' ? req.body.id_token.trim() : '';
      if (idToken.length < 20 || idToken.length > 8192) {
        return res.status(400).json({ error: 'A valid Google GIS id_token is required.' });
      }
      const verifyUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`;
      const gRes = await fetch(verifyUrl, { headers: { Accept: 'application/json' } });
      const info = (await gRes.json().catch(() => null)) as Record<string, string> | null;
      if (!gRes.ok || !info || !info.sub || !info.email) {
        return res.status(401).json({ error: 'Google ID token verification failed.' });
      }
      const expectedAud =
        process.env.GOOGLE_CLIENT_ID?.trim() || process.env.VITE_GOOGLE_CLIENT_ID?.trim();
      if (expectedAud && info.aud !== expectedAud) {
        return res
          .status(401)
          .json({ error: 'Google ID token audience does not match configured GOOGLE_CLIENT_ID.' });
      }
      if (info.email_verified !== 'true') {
        return res.status(403).json({ error: 'Google account email must be verified.' });
      }

      const signed = signBridgeSessionToken(
        {
          sub: info.sub,
          email: info.email,
          name: info.name || info.email,
          authMethod: 'google',
        },
        SESSION_SIGNING_KEY,
      );
      return res.json({
        session_token: signed.token,
        expires_at: signed.expiresAt,
        agent_name: process.env.AGENT_NAME?.trim() || undefined,
        user: {
          sub: info.sub,
          email: info.email,
          name: info.name || info.email,
        },
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to verify Google ID token.',
      });
    }
  });

  // Real Firebase Auth ID token verification (works on every Firebase tier without Admin IAM)
  app.post('/v1/auth/firebase', async (req, res) => {
    try {
      if (!firebaseAppletConfig?.apiKey || !firebaseAppletConfig?.projectId) {
        return res.status(503).json({ error: 'Firebase Auth is not configured on this server.' });
      }
      const idToken = typeof req.body?.id_token === 'string' ? req.body.id_token.trim() : '';
      if (idToken.length < 20 || idToken.length > 8192) {
        return res.status(400).json({ error: 'A valid Firebase ID token is required.' });
      }
      // Check JWT claims match this Firebase project before calling Identity Toolkit
      const parts = idToken.split('.');
      if (parts.length !== 3) {
        return res.status(401).json({ error: 'Malformed Firebase ID token.' });
      }
      let jwtPayload: { aud?: string; iss?: string; sub?: string; exp?: number } | null = null;
      try {
        jwtPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      } catch {
        return res.status(401).json({ error: 'Invalid Firebase ID token payload.' });
      }
      const expectedIss = `https://securetoken.google.com/${firebaseAppletConfig.projectId}`;
      if (
        !jwtPayload ||
        jwtPayload.aud !== firebaseAppletConfig.projectId ||
        jwtPayload.iss !== expectedIss ||
        !jwtPayload.sub ||
        (typeof jwtPayload.exp === 'number' && jwtPayload.exp * 1000 <= Date.now())
      ) {
        return res.status(401).json({ error: 'Firebase token audience, issuer, or expiry check failed.' });
      }

      const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseAppletConfig.apiKey)}`;
      const gRes = await fetch(lookupUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const lookupData = (await gRes.json().catch(() => null)) as {
        users?: Array<{
          localId?: string;
          email?: string;
          displayName?: string;
          emailVerified?: boolean;
          disabled?: boolean;
        }>;
      } | null;
      const fbUser = lookupData?.users?.[0];
      if (!gRes.ok || !fbUser || !fbUser.localId || !fbUser.email || fbUser.localId !== jwtPayload.sub) {
        return res.status(401).json({ error: 'Firebase ID token verification failed.' });
      }
      if (fbUser.disabled) {
        return res.status(403).json({ error: 'Firebase account is disabled.' });
      }
      if (!fbUser.emailVerified) {
        return res.status(403).json({ error: 'Google account email must be verified.' });
      }

      const signed = signBridgeSessionToken(
        {
          sub: fbUser.localId,
          email: fbUser.email,
          name: fbUser.displayName || fbUser.email,
          authMethod: 'google',
        },
        SESSION_SIGNING_KEY,
      );
      return res.json({
        session_token: signed.token,
        expires_at: signed.expiresAt,
        agent_name: process.env.AGENT_NAME?.trim() || undefined,
        auth_method: 'firebase-google',
        user: {
          sub: fbUser.localId,
          email: fbUser.email,
          name: fbUser.displayName || fbUser.email,
        },
      });
    } catch (err) {
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to verify Firebase ID token.',
      });
    }
  });

  // List bridge sessions
  app.get('/v1/sessions', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) return res.status(401).json({ error: 'Valid Authorization: Bearer token required.' });
    const list = Array.from(bridgeSessions.values())
      .filter((s) => claims.authMethod === 'operator' || s.ownerSub === claims.sub)
      .sort((a, b) => b.updated_at - a.updated_at)
      .map((s) => ({
        session_id: s.session_id,
        title: s.title,
        workspace: s.workspace,
        agent_name: s.agent_name,
        message_count: s.messages.length,
        created_at: s.created_at,
        updated_at: s.updated_at,
      }));
    return res.json({ sessions: list });
  });

  // Create bridge session
  app.post('/v1/sessions', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) return res.status(401).json({ error: 'Valid Authorization: Bearer token required.' });
    const now = Date.now();
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 80)
        : 'Blackboard Studio Session';
    const wsName =
      typeof req.body?.workspace === 'string' && req.body.workspace.trim()
        ? req.body.workspace.trim().slice(0, 40)
        : 'blackboard';
    const session: StoredBridgeSession = {
      session_id: `sess-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      title,
      workspace: wsName,
      ownerSub: claims.sub,
      ownerEmail: claims.email,
      agent_name: process.env.AGENT_NAME?.trim() || undefined,
      created_at: now,
      updated_at: now,
      messages: [],
    };
    bridgeSessions.set(session.session_id, session);
    schedulePersist();
    appendFeedEvent({
      stream: 'agent_inbox',
      eventType: 'session.created',
      projectId: 'proj-offc',
      actor: claims.name || claims.email,
      summary: `Opened live bridge session ${session.session_id} (${session.title}).`,
      source: 'live',
      agentSource: 'builtin-bridge',
    });
    return res.status(201).json({
      session_id: session.session_id,
      title: session.title,
      workspace: session.workspace,
      agent_name: session.agent_name,
      created_at: session.created_at,
    });
  });

  // Fetch session messages (supports optional ?since=<ms> cursor)
  app.get('/v1/sessions/:id/messages', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) return res.status(401).json({ error: 'Valid Authorization: Bearer token required.' });
    const session = bridgeSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Bridge session not found.' });
    if (claims.authMethod !== 'operator' && session.ownerSub !== claims.sub) {
      return res.status(403).json({ error: 'Not authorized to access this session.' });
    }
    const sinceMs = Number(req.query.since) || 0;
    const messages = sinceMs > 0
      ? session.messages.filter((m) => m.created_at > sinceMs)
      : session.messages;
    return res.json({ session_id: session.session_id, messages });
  });

  // Post a message to a bridge session (also ticks live via SSE + Unified Feed)
  app.post('/v1/sessions/:id/messages', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) return res.status(401).json({ error: 'Valid Authorization: Bearer token required.' });
    const session = bridgeSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Bridge session not found.' });
    if (claims.authMethod !== 'operator' && session.ownerSub !== claims.sub) {
      return res.status(403).json({ error: 'Not authorized to write to this session.' });
    }
    const rawContent =
      typeof req.body?.content === 'string'
        ? req.body.content
        : typeof req.body?.text === 'string'
          ? req.body.text
          : '';
    const content = rawContent.trim().slice(0, 4000);
    if (!content) {
      return res.status(400).json({ error: 'Message content cannot be empty.' });
    }
    const rawRole = String(req.body?.role ?? 'user').toLowerCase();
    const role: StoredBridgeMessage['role'] =
      rawRole === 'assistant' ? 'assistant' : rawRole === 'system' ? 'system' : 'user';
    const msg: StoredBridgeMessage = {
      id: `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      role,
      content,
      created_at: Date.now(),
      source: typeof req.body?.source === 'string' ? req.body.source.slice(0, 40) : 'operator-ui',
      agent_name:
        typeof req.body?.agent_name === 'string' ? req.body.agent_name.slice(0, 48) : undefined,
    };
    session.messages.push(msg);
    session.messages = session.messages.slice(-200);
    session.updated_at = msg.created_at;
    schedulePersist();

    broadcastSessionSse(session.session_id, 'message', msg);
    const ticketMatch = content.match(/\b([A-Z]{2,6}-\d{1,5})\b/);
    const matchedTicket = ticketMatch
      ? workspace.tickets.find((t) => t.key === ticketMatch[1])
      : undefined;
    appendFeedEvent({
      id: `bridge-turn-${msg.id}`,
      stream: 'agent_inbox',
      eventType: role === 'user' ? 'agent.prompt' : 'agent.turn',
      projectId: matchedTicket?.projectId ?? 'proj-offc',
      ticketKey: matchedTicket?.key ?? ticketMatch?.[1],
      actor: role === 'user' ? claims.name || 'You (Operator)' : msg.agent_name || 'Bridge Agent',
      summary: `[${session.session_id.slice(0, 12)}] ${content.slice(0, 140)}`,
      source: 'live',
      agentSource: msg.source,
    });

    return res.status(201).json({ session_id: session.session_id, message: msg, messages: session.messages });
  });

  // Issue a short-lived single-use SSE stream ticket (keeps Bearer token out of query strings)
  app.post('/v1/sessions/:id/stream-ticket', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) return res.status(401).json({ error: 'Valid Authorization: Bearer token required.' });
    const session = bridgeSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Bridge session not found.' });
    if (claims.authMethod !== 'operator' && session.ownerSub !== claims.sub) {
      return res.status(403).json({ error: 'Not authorized to stream this session.' });
    }
    const issued = streamTickets.issue(session.session_id, claims.sub);
    return res.json({ ticket: issued.ticket, expires_at: issued.expiresAt });
  });

  // Live SSE stream for an individual bridge session
  app.get('/v1/sessions/:id/stream', (req, res) => {
    const sessionId = req.params.id;
    const ticketParam = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const bearerClaims = authenticateBridgeRequest(req);
    const ticketRec = ticketParam ? streamTickets.consume(ticketParam, sessionId) : null;
    if (!bearerClaims && !ticketRec) {
      return res.status(401).json({ error: 'Valid stream ticket or Bearer token required.' });
    }
    const session = bridgeSessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'Bridge session not found.' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let subs = sessionSseClients.get(sessionId);
    if (!subs) {
      subs = new Set();
      sessionSseClients.set(sessionId, subs);
    }
    subs.add(res);

    writeSseFrame(res, 'snapshot', { session_id: sessionId, messages: session.messages });

    const keepalive = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepalive);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepalive);
      const set = sessionSseClients.get(sessionId);
      if (set) {
        set.delete(res);
        if (set.size === 0) sessionSseClients.delete(sessionId);
      }
    });
  });

  // Real Agent Source of Truth Ingestion Endpoint (Cursor / Cloud Agents / CI Runners)
  app.post('/v1/ingest/turn', (req, res) => {
    const claims = authenticateBridgeRequest(req);
    if (!claims) {
      return res.status(401).json({
        error: 'Valid Authorization: Bearer token required (use session_token or AGENT_INGEST_TOKEN).',
      });
    }
    try {
      const turn = normalizeInboundAgentTurn(req.body);
      const now = Date.now();

      // 1. Resolve target session (provided ID, or latest active session, or auto-created inbox)
      let session: StoredBridgeSession | undefined;
      if (turn.sessionId) {
        session = bridgeSessions.get(turn.sessionId);
      }
      if (!session) {
        const sorted = Array.from(bridgeSessions.values()).sort((a, b) => b.updated_at - a.updated_at);
        session = sorted[0];
      }
      if (!session) {
        session = {
          session_id: turn.sessionId || 'sess-agent-live',
          title: 'Live Agent Turn Inbox',
          workspace: 'blackboard',
          ownerSub: claims.sub,
          ownerEmail: claims.email,
          agent_name: turn.agentName,
          created_at: now,
          updated_at: now,
          messages: [],
        };
        bridgeSessions.set(session.session_id, session);
      }

      const msg: StoredBridgeMessage = {
        id: `turn-${now}-${crypto.randomBytes(3).toString('hex')}`,
        role: turn.role,
        content: turn.content,
        created_at: now,
        source: turn.source,
        agent_name: turn.agentName,
        ticket_key: turn.ticketKey,
      };
      session.messages.push(msg);
      session.messages = session.messages.slice(-200);
      session.updated_at = now;
      broadcastSessionSse(session.session_id, 'message', msg);

      // 2. Resolve project & optional linked ticket
      const matchedTicket = turn.ticketKey
        ? workspace.tickets.find((t) => t.key.toUpperCase() === turn.ticketKey)
        : undefined;
      const matchedProject =
        (matchedTicket && workspace.projects.find((p) => p.id === matchedTicket.projectId)) ||
        (turn.projectKey && workspace.projects.find((p) => p.key.toUpperCase() === turn.projectKey)) ||
        workspace.projects.find((p) => p.id === 'proj-offc') ||
        workspace.projects[0];
      const projectId = matchedProject?.id ?? 'proj-offc';

      // 3. Append comment to matching ticket so Cursor/cloud turns attach directly to issues
      let updatedTicket: WorkItem | null = null;
      if (matchedTicket) {
        const comment: TicketComment = {
          id: `cmt-agent-${now}-${crypto.randomBytes(2).toString('hex')}`,
          author: `${turn.agentName} (${turn.source})`,
          role: 'agent',
          body: turn.content.slice(0, 1200),
          createdAt: now,
        };
        workspace.tickets = appendTicketComment(workspace.tickets, matchedTicket.id, comment);
        updatedTicket = workspace.tickets.find((t) => t.id === matchedTicket.id) ?? null;
        if (updatedTicket) {
          broadcast('ticket:updated', updatedTicket);
        }
      }

      // 4. Upsert live mission if included (real agent SoT!)
      let upsertedMission: SubAgentMission | null = null;
      if (turn.mission) {
        upsertedMission = {
          id: turn.mission.id,
          projectId,
          ticketKey: matchedTicket?.key ?? turn.ticketKey,
          name: turn.mission.name,
          task: turn.mission.task,
          status: turn.mission.status,
          progress: turn.mission.progress,
          etaSeconds: turn.mission.etaSeconds,
          gpuPercent: turn.mission.gpuPercent,
          vramGb: turn.mission.vramGb,
          hostNode: turn.mission.hostNode,
          source: 'live',
          agentSource: turn.source,
          updatedAt: now,
        };
        const existsIdx = workspace.missions.findIndex((m) => m.id === upsertedMission!.id);
        if (existsIdx >= 0) {
          workspace.missions = workspace.missions.map((m, i) =>
            i === existsIdx ? upsertedMission! : m,
          );
        } else {
          workspace.missions = [upsertedMission, ...workspace.missions].slice(0, 20);
        }
        broadcast('missions:updated', workspace.missions);
        broadcastFeedSse('missions', workspace.missions, projectId);
      }

      // 5. Update pushed real host telemetry if included (adapter-or-omit GPU/VRAM)
      if (turn.telemetry) {
        pushedTelemetry = {
          hostName: turn.telemetry.hostName,
          cpuPercent: turn.telemetry.cpuPercent,
          ramUsedGb: turn.telemetry.ramUsedGb,
          ramTotalGb: turn.telemetry.ramTotalGb,
          gpuPercent: turn.telemetry.gpuPercent || undefined,
          vramUsedGb: turn.telemetry.vramUsedGb || undefined,
          vramTotalGb: turn.telemetry.vramTotalGb || undefined,
          receivedAt: now,
        };
        const liveTelemetry = getHostTelemetry();
        broadcastFeedSse('telemetry', liveTelemetry);
      }

      // 6. Append to unified feed + broadcast WS & SSE
      const feedEvent = appendFeedEvent({
        id: `bridge-turn-${msg.id}`,
        stream: 'agent_inbox',
        eventType: 'agent.turn',
        projectId,
        ticketKey: matchedTicket?.key ?? turn.ticketKey,
        actor: turn.agentName,
        summary: filterDisclosedText(`[${turn.source}] ${turn.content.slice(0, 140)}`),
        source: 'live',
        agentSource: turn.source,
      });

      // 7. Optional dual-write to Office herdr when paired (game patrol telemetry contract)
      void officeLive
        .pushHerdrTelemetry([
          ingestTurnToHerdrRow({
            agentName: turn.agentName,
            source: turn.source,
            content: turn.content,
            ticketKey: turn.ticketKey,
          }),
        ])
        .catch(() => {
          /* soft-fail */
        });

      schedulePersist();

      return res.status(201).json({
        ingested: true,
        session_id: session.session_id,
        message: msg,
        feedEvent,
        mission: upsertedMission,
        ticket: updatedTicket,
        telemetry: getHostTelemetry(),
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid agent turn payload.',
      });
    }
  });

  // 1c. Create project
  app.post('/api/projects', (req, res) => {
    const { key, name, description, repoRef, leadName } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ error: 'Project name must be at least 2 characters.' });
    }
    const normalizedKey = normalizeProjectKey(typeof key === 'string' && key.trim() ? key : name);
    if (workspace.projects.some((p) => p.key === normalizedKey)) {
      return res.status(409).json({ error: `Project key ${normalizedKey} already exists.` });
    }
    const project: Project = {
      id: `proj-${normalizedKey.toLowerCase()}-${Date.now().toString(36).slice(-4)}`,
      key: normalizedKey,
      name: name.trim().slice(0, 64),
      description:
        typeof description === 'string' && description.trim()
          ? description.trim().slice(0, 240)
          : 'Engineering project workspace.',
      repoRef:
        typeof repoRef === 'string' && repoRef.trim()
          ? repoRef.trim().slice(0, 80)
          : `workspace/${normalizedKey.toLowerCase()}`,
      defaultBranch: 'main',
      leadName:
        typeof leadName === 'string' && leadName.trim() ? leadName.trim().slice(0, 48) : 'You (Operator)',
      createdAt: Date.now(),
    };
    workspace.projects = [...workspace.projects, project];
    broadcast('project:created', project);
    appendFeedEvent({
      stream: 'tickets',
      eventType: 'project.created',
      projectId: project.id,
      actor: project.leadName,
      summary: `Created project ${project.key} (${project.name}).`,
    });
    return res.status(201).json({ project });
  });

  // 1d. Create ticket / work item
  app.post('/api/tickets', (req, res) => {
    const { projectId, title, description, kind, priority, assignee, labels, branchOrPr } = req.body ?? {};
    if (typeof title !== 'string' || title.trim().length < 3) {
      return res.status(400).json({ error: 'Ticket title must be at least 3 characters.' });
    }
    const targetProject =
      workspace.projects.find((p) => p.id === projectId) ?? workspace.projects[0];
    if (!targetProject) {
      return res.status(400).json({ error: 'No target project available.' });
    }
    const validKinds = new Set<TicketKind>(['bug', 'feature', 'task', 'agent_run']);
    const validPriorities = new Set<TicketPriority>(['p0', 'p1', 'p2', 'p3']);
    const { number, key } = nextTicketKeyForProject(targetProject, workspace.tickets);
    const now = Date.now();
    const ticket: WorkItem = {
      id: `tkt-${targetProject.key.toLowerCase()}-${number}-${now.toString(36).slice(-3)}`,
      number,
      key,
      projectId: targetProject.id,
      title: title.trim().slice(0, 140),
      description: typeof description === 'string' ? description.trim().slice(0, 1200) : '',
      kind: validKinds.has(kind) ? kind : 'task',
      status: 'triage',
      priority: validPriorities.has(priority) ? priority : 'p2',
      assignee:
        typeof assignee === 'string' && assignee.trim()
          ? assignee.trim().slice(0, 48)
          : 'Unassigned',
      labels: Array.isArray(labels)
        ? labels
            .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
            .map((l) => l.trim().slice(0, 24))
            .slice(0, 6)
        : [],
      branchOrPr:
        typeof branchOrPr === 'string' && branchOrPr.trim() ? branchOrPr.trim().slice(0, 80) : undefined,
      comments: [],
      createdAt: now,
      updatedAt: now,
    };
    workspace.tickets = upsertTicket(workspace.tickets, ticket);
    broadcast('ticket:created', ticket);
    appendFeedEvent({
      stream: 'tickets',
      eventType: 'ticket.created',
      projectId: targetProject.id,
      ticketKey: ticket.key,
      actor: 'You (Operator)',
      summary: `Opened ${ticket.key}: ${ticket.title}`,
    });
    return res.status(201).json({ ticket });
  });

  // 1e. Update ticket status / priority / assignee / fields
  app.patch('/api/tickets/:id', (req, res) => {
    const existing = workspace.tickets.find((t) => t.id === req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    const { status, priority, assignee, title, description, branchOrPr } = req.body ?? {};
    const validStatuses = new Set<TicketStatus>([
      'triage',
      'in_progress',
      'in_review',
      'blocked',
      'done',
    ]);
    const validPriorities = new Set<TicketPriority>(['p0', 'p1', 'p2', 'p3']);

    const updated: WorkItem = {
      ...existing,
      status: validStatuses.has(status) ? status : existing.status,
      priority: validPriorities.has(priority) ? priority : existing.priority,
      assignee:
        typeof assignee === 'string' && assignee.trim()
          ? assignee.trim().slice(0, 48)
          : existing.assignee,
      title:
        typeof title === 'string' && title.trim().length >= 3
          ? title.trim().slice(0, 140)
          : existing.title,
      description:
        typeof description === 'string' ? description.trim().slice(0, 1200) : existing.description,
      branchOrPr:
        typeof branchOrPr === 'string' ? branchOrPr.trim().slice(0, 80) || undefined : existing.branchOrPr,
      updatedAt: Date.now(),
    };
    workspace.tickets = upsertTicket(workspace.tickets, updated);
    broadcast('ticket:updated', updated);
    appendFeedEvent({
      stream: 'tickets',
      eventType: 'ticket.updated',
      projectId: updated.projectId,
      ticketKey: updated.key,
      actor: 'You (Operator)',
      summary: `Updated ${updated.key} (${updated.status.replace('_', ' ')} · ${updated.priority.toUpperCase()} · ${updated.assignee}).`,
    });
    return res.json({ ticket: updated });
  });

  // 1f. Append ticket comment
  app.post('/api/tickets/:id/comments', (req, res) => {
    const existing = workspace.tickets.find((t) => t.id === req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    const { body, author, role } = req.body ?? {};
    if (typeof body !== 'string' || body.trim().length < 2) {
      return res.status(400).json({ error: 'Comment text must be at least 2 characters.' });
    }
    const comment: TicketComment = {
      id: `cmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      author:
        typeof author === 'string' && author.trim() ? author.trim().slice(0, 48) : 'You (Operator)',
      role: role === 'agent' || role === 'system' ? role : 'human',
      body: body.trim().slice(0, 1200),
      createdAt: Date.now(),
    };
    workspace.tickets = appendTicketComment(workspace.tickets, existing.id, comment);
    const updated = workspace.tickets.find((t) => t.id === existing.id)!;
    broadcast('ticket:updated', updated);
    appendFeedEvent({
      stream: 'tickets',
      eventType: 'ticket.commented',
      projectId: updated.projectId,
      ticketKey: updated.key,
      actor: comment.author,
      summary: `Commented on ${updated.key}: "${comment.body.slice(0, 72)}"`,
    });
    return res.status(201).json({ ticket: updated, comment });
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

      workspace.gates = transition.gates.map((g) =>
        g.id === gateId
          ? {
              ...g,
              // Soft product gate: signature + audit only — host never executes payload.
              execution:
                decision === 'approved' || decision === 'modified'
                  ? 'signed_not_executed'
                  : g.execution ?? 'n/a',
            }
          : g,
      );
      const updatedGate = workspace.gates.find((g) => g.id === gateId)!;

      // Update linked mission status when CI push gate is approved/modified
      if (gateId === 'gate-prod-push' && (decision === 'approved' || decision === 'modified')) {
        workspace.missions = workspace.missions.map((m) =>
          m.id === 'mission-ci'
            ? {
                ...m,
                status: 'completed',
                progress: 100,
                etaSeconds: 0,
                task: 'Signed (not executed) · release/v3.2 gate closed',
              }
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
          summary: `${decision.replace('_', ' ')} (signed · not executed): ${gate.title}`,
          signature: signatureBase64.slice(0, 32),
          biometricVerified: Boolean(biometricVerified),
        },
        prevHash,
      );

      workspace.auditLog.push(auditEntry);
      broadcast('gate:updated', updatedGate);
      broadcast('audit:appended', auditEntry);

      // Optional Office notify when paired (game Approver stays soft; directive is best-effort).
      let officeDirective: { ok: boolean; detail: string; live: boolean } | undefined;
      if (decision === 'approved' || decision === 'modified') {
        officeDirective = await officeLive.sendDirective(
          `Gate ${gateId} ${decision}: ${gate.title} · signed · not executed`,
          'levi',
        );
      }

      return res.json({
        gate: updatedGate,
        auditEntry,
        missions: workspace.missions,
        execution: 'signed_not_executed',
        officeDirective,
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
        typeof agentName === 'string' && agentName.trim() ? agentName.trim().slice(0, 32) : 'Levi';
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
        typeof agentName === 'string' && agentName.trim() ? agentName.trim().slice(0, 32) : 'Levi';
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
        `Current host telemetry: CPU ${telemetry.cpuPercent}%, RAM ${telemetry.ramUsedGb}/${telemetry.ramTotalGb} GB` +
          (typeof telemetry.gpuPercent === 'number'
            ? `, GPU ${telemetry.gpuPercent}%`
            : ', GPU unknown') +
          (typeof telemetry.vramUsedGb === 'number' && typeof telemetry.vramTotalGb === 'number'
            ? `, VRAM ${telemetry.vramUsedGb}/${telemetry.vramTotalGb} GB`
            : ', VRAM omitted') +
          (telemetry.gpuBackendLabel ? ` (${telemetry.gpuBackendLabel})` : '') +
          '.',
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
                  {
                    label: 'VRAM',
                    value:
                      typeof telemetry.vramUsedGb === 'number'
                        ? `${telemetry.vramUsedGb} GB`
                        : 'unknown',
                    delta:
                      typeof telemetry.vramTotalGb === 'number'
                        ? `of ${telemetry.vramTotalGb} GB`
                        : 'adapter-or-omit',
                    status: 'nominal',
                  },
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
          hostMachine: 'blackboard-host',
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

      schedulePersist();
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
        : 'Levi';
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
            schedulePersist();
            break;
          }
          case 'stroke:remove': {
            const strokeId = String(payload?.id ?? '');
            if (!strokeId) return;
            workspace.strokes = removeStrokeById(workspace.strokes, strokeId);
            broadcast('stroke:remove', { id: strokeId }, ws);
            schedulePersist();
            break;
          }
          case 'strokes:clear': {
            workspace.strokes = [];
            broadcast('strokes:clear', {}, ws);
            schedulePersist();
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
              schedulePersist();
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
            schedulePersist();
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

  startOfficeHolodeckSseBridge((eventName, payload) => {
    if (
      eventName === 'holodeck_updated' ||
      eventName === 'workforce' ||
      eventName === 'presence'
    ) {
      appendFeedEvent({
        stream: 'presence',
        eventType: `office.${eventName}`,
        projectId: 'proj-offc',
        actor: officeLive.managerName || 'Office',
        summary: filterDisclosedText(`Office SSE · ${eventName}`),
        source: 'live',
        agentSource: 'office_herdr',
      });
      broadcastFeedSse('office', { event: eventName, payload });
    }
  });

  // Best-effort loopback auto-pair at boot (operator token file / env only).
  void officeLive.ensurePaired().then((pair) => {
    if (pair.paired) {
      console.log(`Office Live paired (${pair.source}) as ${pair.managerName || 'Levi'}`);
    } else {
      console.log('Office Live: unpaired (soft-fail). GIS handshake unchanged; set KUROSHIO_PAIR_TOKEN_FILE for operator auto-pair.');
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Blackboard server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Blackboard server:', err);
  process.exit(1);
});
