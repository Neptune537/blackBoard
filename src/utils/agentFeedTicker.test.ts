import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bridgeMessageToFeedEvent,
  computePollBackoffMs,
  diffNewBridgeMessages,
  resolveDefaultBridgeUrl,
} from './agentFeedTicker';

test('resolveDefaultBridgeUrl prefers env, local Office bridge on loopback, same-origin when hosted', () => {
  assert.equal(
    resolveDefaultBridgeUrl('http://127.0.0.1:8787/', 'https://blackboard.run.app'),
    'http://127.0.0.1:8787',
  );
  assert.equal(
    resolveDefaultBridgeUrl('', 'https://blackboard.run.app/'),
    'https://blackboard.run.app',
  );
  // Local happy path: Office Live Rust bridge (Google-only; no pair-token paste)
  assert.equal(resolveDefaultBridgeUrl('', 'http://localhost:3000'), 'http://127.0.0.1:8787');
  assert.equal(resolveDefaultBridgeUrl(undefined, undefined), 'http://127.0.0.1:8787');
});

test('diffNewBridgeMessages deduplicates and returns only genuinely new messages in order', () => {
  const initial = [
    { id: 'm1', role: 'user' as const, content: 'Hello', createdAt: 1000 },
  ];
  const poll1 = [
    { id: 'm1', role: 'user' as const, content: 'Hello', createdAt: 1000 },
    { id: 'm2', role: 'assistant' as const, content: 'Cursor turn complete on ROBO-101', createdAt: 2000 },
  ];
  const r1 = diffNewBridgeMessages(initial, poll1);
  assert.equal(r1.added.length, 1);
  assert.equal(r1.added[0].id, 'm2');
  assert.equal(r1.merged.length, 2);

  // Re-polling identical payload produces zero duplicates
  const r2 = diffNewBridgeMessages(r1.merged, poll1);
  assert.equal(r2.added.length, 0);
  assert.equal(r2.merged.length, 2);
});

test('bridgeMessageToFeedEvent extracts ticket keys and formats live agent_inbox event', () => {
  const ev = bridgeMessageToFeedEvent(
    {
      id: 'turn-99',
      role: 'assistant',
      content: 'Patched PID clamp for ROBO-101 and verified tests.',
      createdAt: 5000,
    },
    { sessionId: 'sess-alpha-1', agentName: 'Cursor Composer', projectId: 'proj-robo' },
  );
  assert.equal(ev.stream, 'agent_inbox');
  assert.equal(ev.ticketKey, 'ROBO-101');
  assert.equal(ev.source, 'live');
  assert.equal(ev.actor, 'Cursor Composer');
  assert.ok(ev.summary.includes('Patched PID clamp'));
});

test('computePollBackoffMs backs off exponentially and caps at 30 seconds', () => {
  assert.equal(computePollBackoffMs(3000, 0), 3000);
  assert.equal(computePollBackoffMs(3000, 1), 6000);
  assert.equal(computePollBackoffMs(3000, 2), 12000);
  assert.equal(computePollBackoffMs(3000, 5), 30000);
});
