import type {
  AvatarUser,
  GateStatus,
  MemoryGraphEdge,
  MemoryGraphNode,
  PermissionGate,
  QueuedOfflineCommand,
  SharedDocument,
  SketchStroke,
} from '../types/blackboard';

/**
 * Idempotently appends a sketch stroke by ID so replayed WebSocket events
 * or reconnection syncs never produce duplicate strokes.
 */
export function mergeStrokeIdempotent(
  strokes: SketchStroke[],
  incoming: SketchStroke,
): SketchStroke[] {
  if (strokes.some((s) => s.id === incoming.id)) {
    return strokes;
  }
  return [...strokes, incoming];
}

/**
 * Removes a stroke by ID; returns the original array if not found.
 */
export function removeStrokeById(strokes: SketchStroke[], strokeId: string): SketchStroke[] {
  const next = strokes.filter((s) => s.id !== strokeId);
  return next.length === strokes.length ? strokes : next;
}

/**
 * Upserts a shared document using last-write-wins timestamp semantics.
 */
export function upsertDocumentLww(
  documents: SharedDocument[],
  incoming: SharedDocument,
): SharedDocument[] {
  const idx = documents.findIndex((d) => d.id === incoming.id);
  if (idx === -1) {
    return [incoming, ...documents];
  }
  if (incoming.updatedAt < documents[idx].updatedAt) {
    return documents;
  }
  const copy = [...documents];
  copy[idx] = incoming;
  return copy;
}

/**
 * Upserts a 3D avatar position and clamps it inside the spatial studio bounds.
 */
export function upsertAvatarClamped(
  avatars: AvatarUser[],
  incoming: AvatarUser,
  bound = 6.5,
): AvatarUser[] {
  const clamped: AvatarUser = {
    ...incoming,
    x: Math.max(-bound, Math.min(bound, incoming.x)),
    z: Math.max(-bound, Math.min(bound, incoming.z)),
  };
  const idx = avatars.findIndex((a) => a.id === clamped.id);
  if (idx === -1) {
    return [...avatars, clamped];
  }
  const copy = [...avatars];
  copy[idx] = { ...copy[idx], ...clamped };
  return copy;
}

/**
 * Applies a permission gate decision transition. Only pending gates can transition
 * to approved/modified; approved or modified gates can transition to rolled_back.
 */
export function applyGateTransition(
  gates: PermissionGate[],
  gateId: string,
  nextStatus: GateStatus,
  options?: { modifiedPayload?: string; signaturePreview?: string; decidedAt?: number },
): { gates: PermissionGate[]; changed: boolean; reason?: string } {
  const idx = gates.findIndex((g) => g.id === gateId);
  if (idx === -1) {
    return { gates, changed: false, reason: 'Gate not found' };
  }
  const current = gates[idx];
  const valid =
    (current.status === 'pending' &&
      (nextStatus === 'approved' || nextStatus === 'modified' || nextStatus === 'rolled_back')) ||
    ((current.status === 'approved' || current.status === 'modified') &&
      nextStatus === 'rolled_back');

  if (!valid) {
    return {
      gates,
      changed: false,
      reason: `Cannot transition gate from ${current.status} to ${nextStatus}`,
    };
  }

  const updated: PermissionGate = {
    ...current,
    status: nextStatus,
    modifiedPayload: options?.modifiedPayload ?? current.modifiedPayload,
    signaturePreview: options?.signaturePreview ?? current.signaturePreview,
    decidedAt: options?.decidedAt ?? Date.now(),
  };

  const copy = [...gates];
  copy[idx] = updated;
  return { gates: copy, changed: true };
}

/**
 * Deduplicates and merges memory graph nodes and edges across multiple Jarvis summaries.
 */
export function mergeMemoryGraph(
  existingNodes: MemoryGraphNode[],
  existingEdges: MemoryGraphEdge[],
  incomingNodes: MemoryGraphNode[],
  incomingEdges: MemoryGraphEdge[],
): { nodes: MemoryGraphNode[]; edges: MemoryGraphEdge[] } {
  const nodeMap = new Map<string, MemoryGraphNode>();
  for (const n of existingNodes) nodeMap.set(n.id, n);
  for (const n of incomingNodes) nodeMap.set(n.id, n);

  const edgeKey = (e: MemoryGraphEdge) => `${e.from}->${e.to}:${e.relation}`;
  const edgeMap = new Map<string, MemoryGraphEdge>();
  for (const e of existingEdges) edgeMap.set(edgeKey(e), e);
  for (const e of incomingEdges) {
    if (nodeMap.has(e.from) && nodeMap.has(e.to)) {
      edgeMap.set(edgeKey(e), e);
    }
  }

  return {
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values()),
  };
}

/**
 * Enqueues an offline command without duplicates and preserves FIFO order.
 */
export function enqueueOfflineCommand(
  queue: QueuedOfflineCommand[],
  command: QueuedOfflineCommand,
): QueuedOfflineCommand[] {
  if (queue.some((item) => item.id === command.id)) {
    return queue;
  }
  return [...queue, command].sort((a, b) => a.queuedAt - b.queuedAt);
}

/**
 * Marks a queued offline command status cleanly.
 */
export function updateQueuedCommandStatus(
  queue: QueuedOfflineCommand[],
  commandId: string,
  status: QueuedOfflineCommand['status'],
): QueuedOfflineCommand[] {
  return queue.map((item) => (item.id === commandId ? { ...item, status } : item));
}
