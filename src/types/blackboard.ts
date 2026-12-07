export type AppTab = 'issues' | 'board' | 'spatial' | 'missions' | 'security';

export type TicketKind = 'bug' | 'feature' | 'task' | 'agent_run';
export type TicketStatus = 'triage' | 'in_progress' | 'in_review' | 'blocked' | 'done';
export type TicketPriority = 'p0' | 'p1' | 'p2' | 'p3';

export interface Project {
  id: string;
  key: string;
  name: string;
  description: string;
  repoRef: string;
  defaultBranch: string;
  leadName: string;
  createdAt: number;
}

export interface TicketComment {
  id: string;
  author: string;
  role: 'human' | 'agent' | 'system';
  body: string;
  createdAt: number;
}

export interface WorkItem {
  id: string;
  number: number;
  key: string;
  projectId: string;
  title: string;
  description: string;
  kind: TicketKind;
  status: TicketStatus;
  priority: TicketPriority;
  assignee: string;
  labels: string[];
  branchOrPr?: string;
  linkedGateId?: string;
  comments: TicketComment[];
  createdAt: number;
  updatedAt: number;
}

export interface UnifiedFeedEvent {
  id: string;
  stream: 'tickets' | 'agent_inbox' | 'gates' | 'telemetry' | 'canvas' | 'presence';
  eventType: string;
  projectId: string;
  ticketKey?: string;
  actor: string;
  summary: string;
  timestamp: number;
  source?: 'live' | 'demo';
  agentSource?: string;
}

export type StrokeTool = 'pen' | 'highlighter' | 'circle' | 'rect' | 'arrow' | 'eraser';

export interface Point2D {
  x: number;
  y: number;
}

export interface SketchStroke {
  id: string;
  projectId?: string;
  authorId: string;
  authorName: string;
  tool: StrokeTool;
  color: string;
  width: number;
  points: Point2D[];
  createdAt: number;
}

export interface SharedDocument {
  id: string;
  projectId?: string;
  ticketKey?: string;
  title: string;
  kind: 'note' | 'spec' | 'schematic' | 'code';
  content: string;
  authorName: string;
  updatedAt: number;
  tags: string[];
  imageUrl?: string;
}

export interface AvatarUser {
  id: string;
  name: string;
  role: string;
  color: string;
  visorColor: string;
  x: number;
  z: number;
  rotationY: number;
  status: 'sketching' | 'reviewing' | 'commanding' | 'idle';
  isSelf?: boolean;
  isJarvis?: boolean;
}

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type GateStatus = 'pending' | 'approved' | 'modified' | 'rolled_back';

export interface PermissionGate {
  id: string;
  projectId?: string;
  ticketKey?: string;
  title: string;
  summary: string;
  agentName: string;
  hostMachine: string;
  category: 'terminal' | 'git_push' | 'cloud_spend' | 'vault_unlock' | 'cad_export';
  riskLevel: RiskLevel;
  requiresBiometric: boolean;
  payload: string;
  modifiedPayload?: string;
  estimatedCost?: string;
  createdAt: number;
  status: GateStatus;
  decidedAt?: number;
  signaturePreview?: string;
}

export interface SubAgentMission {
  id: string;
  projectId?: string;
  ticketKey?: string;
  name: string;
  task: string;
  status: 'running' | 'awaiting_gate' | 'completed' | 'queued';
  progress: number;
  etaSeconds: number;
  gpuPercent: number;
  vramGb: number;
  hostNode: string;
  source?: 'live' | 'demo';
  agentSource?: string;
  updatedAt?: number;
}

export interface HostTelemetry {
  hostName: string;
  meshProtocol: string;
  meshIp: string;
  cpuPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  gpuPercent: number;
  vramUsedGb: number;
  vramTotalGb: number;
  uptimeSeconds: number;
  connectedPeers: number;
  timestamp: number;
  telemetrySource?: 'server_host' | 'agent_push';
}

export interface MemoryGraphNode {
  id: string;
  label: string;
  category: 'concept' | 'decision' | 'component' | 'action';
}

export interface MemoryGraphEdge {
  from: string;
  to: string;
  relation: string;
}

export interface GenerativeDiffCard {
  id: string;
  projectId?: string;
  ticketKey?: string;
  type: 'diff';
  title: string;
  filePath: string;
  summary: string;
  hunks: Array<{
    type: 'context' | 'add' | 'remove';
    line: string;
  }>;
  createdAt: number;
}

export interface GenerativeCadCard {
  id: string;
  projectId?: string;
  ticketKey?: string;
  type: 'cad';
  title: string;
  summary: string;
  shape: 'actuator' | 'enclosure' | 'drone_frame' | 'sensor_pod';
  dimensionsMm: { x: number; y: number; z: number };
  material: string;
  massGrams: number;
  notes: string[];
  createdAt: number;
}

export interface GenerativeSummaryCard {
  id: string;
  projectId?: string;
  ticketKey?: string;
  type: 'summary';
  title: string;
  overview: string;
  keyDecisions: string[];
  actionItems: Array<{ owner: string; task: string; priority: 'high' | 'normal' }>;
  memoryNodes: MemoryGraphNode[];
  memoryEdges: MemoryGraphEdge[];
  createdAt: number;
}

export interface GenerativeTelemetryCard {
  id: string;
  projectId?: string;
  ticketKey?: string;
  type: 'telemetry';
  title: string;
  summary: string;
  metrics: Array<{ label: string; value: string; delta: string; status: 'nominal' | 'caution' | 'critical' }>;
  series: number[];
  createdAt: number;
}

/** Live agent / bridge turn mirrored into the generative feed (Office Live or POSTed agents). */
export interface GenerativeAgentMessageCard {
  id: string;
  projectId?: string;
  ticketKey?: string;
  type: 'agent';
  title: string;
  summary: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  agentName?: string;
  source?: 'bridge' | 'ws' | 'api';
  bridgeMessageId?: string;
  createdAt: number;
}

export type GenerativeCard =
  | GenerativeDiffCard
  | GenerativeCadCard
  | GenerativeSummaryCard
  | GenerativeTelemetryCard
  | GenerativeAgentMessageCard;

export interface QueuedOfflineCommand {
  id: string;
  prompt: string;
  mode: 'voice' | 'text' | 'sketch';
  queuedAt: number;
  status: 'queued' | 'syncing' | 'executed' | 'failed';
  imageSnapshot?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  eventType: 'device_paired' | 'gate_approved' | 'gate_modified' | 'gate_rolled_back' | 'biometric_verified';
  actorDeviceId: string;
  keyFingerprint: string;
  targetId: string;
  summary: string;
  signature: string;
  biometricVerified: boolean;
  prevHash: string;
  entryHash: string;
}

export interface WorkspaceState {
  roomId: string;
  projects: Project[];
  tickets: WorkItem[];
  feedEvents: UnifiedFeedEvent[];
  strokes: SketchStroke[];
  documents: SharedDocument[];
  avatars: AvatarUser[];
  backdropUrl: string | null;
  gates: PermissionGate[];
  missions: SubAgentMission[];
  cards: GenerativeCard[];
  auditLog: AuditLogEntry[];
}
