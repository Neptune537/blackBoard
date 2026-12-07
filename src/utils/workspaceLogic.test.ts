import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGateTransition,
  enqueueOfflineCommand,
  mergeMemoryGraph,
  mergeStrokeIdempotent,
  removeStrokeById,
  updateQueuedCommandStatus,
  upsertAvatarClamped,
  upsertDocumentLww,
} from './workspaceLogic';
import type { AvatarUser, PermissionGate, SharedDocument, SketchStroke } from '../types/blackboard';

test('mergeStrokeIdempotent ignores duplicate stroke IDs on reconnect', () => {
  const stroke: SketchStroke = {
    id: 'str-1',
    authorId: 'u1',
    authorName: 'Maya',
    tool: 'pen',
    color: '#60A5FA',
    width: 3,
    points: [
      { x: 10, y: 12 },
      { x: 40, y: 45 },
    ],
    createdAt: 1000,
  };

  const once = mergeStrokeIdempotent([], stroke);
  const twice = mergeStrokeIdempotent(once, stroke);
  assert.equal(once.length, 1);
  assert.equal(twice.length, 1);
  assert.equal(removeStrokeById(twice, 'str-1').length, 0);
});

test('upsertDocumentLww preserves newer document updates over stale ones', () => {
  const docV2: SharedDocument = {
    id: 'doc-1',
    title: 'Actuator Spec',
    kind: 'spec',
    content: 'Torque target: 4.8 Nm',
    authorName: 'Maya',
    updatedAt: 2000,
    tags: ['hardware'],
  };
  const docV1Stale: SharedDocument = {
    ...docV2,
    content: 'Torque target: 2.0 Nm',
    updatedAt: 1500,
  };

  const state = upsertDocumentLww([docV2], docV1Stale);
  assert.equal(state[0].content, 'Torque target: 4.8 Nm');
});

test('upsertAvatarClamped bounds 3D coordinates inside studio perimeter', () => {
  const avatar: AvatarUser = {
    id: 'a1',
    name: 'Liam',
    role: 'Robotics Lead',
    color: '#3B82F6',
    visorColor: '#93C5FD',
    x: 42,
    z: -19,
    rotationY: 0,
    status: 'sketching',
  };
  const next = upsertAvatarClamped([], avatar, 6.5);
  assert.equal(next[0].x, 6.5);
  assert.equal(next[0].z, -6.5);
});

test('applyGateTransition enforces valid state transitions and rollback support', () => {
  const gate: PermissionGate = {
    id: 'gate-1',
    title: 'Deploy firmware v2.4',
    summary: 'Push compiled STM32 image over mesh.',
    agentName: 'BuildRunner',
    hostMachine: 'workstation-01',
    category: 'git_push',
    riskLevel: 'high',
    requiresBiometric: true,
    payload: 'git push origin release/v2.4',
    createdAt: 1000,
    status: 'pending',
  };

  const approved = applyGateTransition([gate], 'gate-1', 'approved', {
    signaturePreview: 'ECDSA:AB12',
    decidedAt: 1200,
  });
  assert.equal(approved.changed, true);
  assert.equal(approved.gates[0].status, 'approved');

  const doubleApprove = applyGateTransition(approved.gates, 'gate-1', 'approved');
  assert.equal(doubleApprove.changed, false);

  const rolledBack = applyGateTransition(approved.gates, 'gate-1', 'rolled_back');
  assert.equal(rolledBack.changed, true);
  assert.equal(rolledBack.gates[0].status, 'rolled_back');
});

test('mergeMemoryGraph deduplicates nodes and drops edges with missing endpoints', () => {
  const merged = mergeMemoryGraph(
    [{ id: 'n1', label: 'Mesh Sync', category: 'concept' }],
    [],
    [
      { id: 'n1', label: 'Mesh Sync', category: 'concept' },
      { id: 'n2', label: 'SQLite Queue', category: 'component' },
    ],
    [
      { from: 'n1', to: 'n2', relation: 'persists_to' },
      { from: 'n1', to: 'missing', relation: 'broken' },
    ],
  );
  assert.equal(merged.nodes.length, 2);
  assert.equal(merged.edges.length, 1);
});

test('offline command queue maintains FIFO order without duplicates', () => {
  let queue = enqueueOfflineCommand([], {
    id: 'cmd-2',
    prompt: 'Summarize chassis changes',
    mode: 'voice',
    queuedAt: 200,
    status: 'queued',
  });
  queue = enqueueOfflineCommand(queue, {
    id: 'cmd-1',
    prompt: 'Generate actuator CAD',
    mode: 'sketch',
    queuedAt: 100,
    status: 'queued',
  });
  queue = enqueueOfflineCommand(queue, {
    id: 'cmd-1',
    prompt: 'Duplicate ignored',
    mode: 'sketch',
    queuedAt: 100,
    status: 'queued',
  });

  assert.equal(queue.length, 2);
  assert.equal(queue[0].id, 'cmd-1');
  const updated = updateQueuedCommandStatus(queue, 'cmd-1', 'executed');
  assert.equal(updated[0].status, 'executed');
});
