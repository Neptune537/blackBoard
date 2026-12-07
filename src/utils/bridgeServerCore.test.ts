import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  extractBearerToken,
  hashOperatorSecret,
  normalizeInboundAgentTurn,
  signBridgeSessionToken,
  StreamTicketStore,
  verifyBridgeSessionToken,
  verifyEnvToken,
  verifyOperatorSecret,
} from './bridgeServerCore';

test('hashOperatorSecret & verifyOperatorSecret enforce length and scrypt constant-time matching', () => {
  assert.throws(() => hashOperatorSecret('short'));
  const record = hashOperatorSecret('kuroshio-operator-passphrase');
  assert.equal(verifyOperatorSecret('kuroshio-operator-passphrase', record), true);
  assert.equal(verifyOperatorSecret('wrong-passphrase', record), false);
  assert.equal(verifyOperatorSecret('', record), false);
  assert.equal(verifyOperatorSecret('kuroshio-operator-passphrase', null), false);
});

test('verifyEnvToken compares tokens safely', () => {
  assert.equal(verifyEnvToken('tok-alpha-123', 'tok-alpha-123'), true);
  assert.equal(verifyEnvToken('tok-alpha-124', 'tok-alpha-123'), false);
  assert.equal(verifyEnvToken('tok-alpha-123', undefined), false);
});

test('signBridgeSessionToken & verifyBridgeSessionToken validate signatures and expiry', () => {
  const key = crypto.randomBytes(32);
  const { token } = signBridgeSessionToken(
    {
      sub: 'user-42',
      email: 'ops@studio.dev',
      name: 'Operator',
      authMethod: 'google',
    },
    key,
    120,
  );
  const verified = verifyBridgeSessionToken(token, key);
  assert.ok(verified);
  assert.equal(verified?.sub, 'user-42');
  assert.equal(verified?.authMethod, 'google');

  // Tampered payload rejected
  const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
  assert.equal(verifyBridgeSessionToken(tampered, key), null);

  // Wrong key rejected
  assert.equal(verifyBridgeSessionToken(token, crypto.randomBytes(32)), null);

  // Expired token rejected
  assert.equal(verifyBridgeSessionToken(token, key, Math.floor(Date.now() / 1000) + 600), null);
});

test('extractBearerToken parses Bearer header cleanly', () => {
  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer   xyz '), 'xyz');
  assert.equal(extractBearerToken('Basic foo'), null);
  assert.equal(extractBearerToken(undefined), null);
});

test('StreamTicketStore enforces single-use session-scoped SSE tickets', () => {
  const store = new StreamTicketStore();
  const issued = store.issue('sess-101', 'owner-1', 10_000);
  assert.equal(store.consume(issued.ticket, 'sess-wrong'), null);
  const fresh = store.issue('sess-101', 'owner-1', 10_000);
  const ok = store.consume(fresh.ticket, 'sess-101');
  assert.ok(ok);
  assert.equal(ok?.ownerSub, 'owner-1');
  // Second consume must fail (single-use)
  assert.equal(store.consume(fresh.ticket, 'sess-101'), null);
});

test('normalizeInboundAgentTurn validates Cursor/cloud turn payloads and clamps fields', () => {
  assert.throws(() => normalizeInboundAgentTurn({}));
  const normalized = normalizeInboundAgentTurn({
    source: 'cursor-agent',
    agent_name: 'Cursor Composer',
    content: 'Implemented PID thermal clamp and ran 20 unit tests.',
    project_key: 'robo',
    ticket_key: 'robo-101',
    mission: {
      id: 'cursor-42',
      task: 'Running tests on ROBO-101',
      status: 'running',
      progress: 145,
      gpu_percent: 38,
      vram_gb: 6.25,
      host_node: 'mbp-m3',
    },
    telemetry: {
      host_name: 'mbp-m3',
      cpu_percent: 44,
      ram_used_gb: 19.2,
      ram_total_gb: 36,
      gpu_percent: 25,
      vram_used_gb: 4.1,
      vram_total_gb: 24,
    },
  });
  assert.equal(normalized.projectKey, 'ROBO');
  assert.equal(normalized.ticketKey, 'ROBO-101');
  assert.equal(normalized.mission?.progress, 100);
  assert.equal(normalized.mission?.vramGb, 6.3);
  assert.equal(normalized.telemetry?.hostName, 'mbp-m3');
});
