import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAIR_PREFIX,
  classifyPresenceStatus,
  localVsLiveStatus,
  normalizeOfficeUrl,
  parsePresenceEnvelope,
  parseWorkforceRows,
  loadPairTokenFromEnv,
} from './officeLive';

test('normalizeOfficeUrl defaults and strips trailing slash', () => {
  assert.equal(normalizeOfficeUrl(''), 'http://127.0.0.1:8899');
  assert.equal(normalizeOfficeUrl('http://10.0.0.1:8899/'), 'http://10.0.0.1:8899');
  assert.equal(normalizeOfficeUrl('127.0.0.1:8899'), 'http://127.0.0.1:8899');
});

test('localVsLiveStatus matches game fallback copy', () => {
  assert.match(localVsLiveStatus('levi', false, true), /pair for live/);
  assert.match(localVsLiveStatus('focus', false, true), /DeepFocus ON \(local\)/);
  assert.match(localVsLiveStatus('ptt', false, true), /PTT ARMED \(local\)/);
  assert.equal(localVsLiveStatus('ptt', true, false), 'PTT disarmed');
});

test('classifyPresenceStatus never wakes on empty/sample', () => {
  assert.equal(classifyPresenceStatus(''), 'unknown');
  assert.equal(classifyPresenceStatus('sleeping'), 'sleeping');
  assert.equal(classifyPresenceStatus('deep_focus'), 'online');
});

test('parseWorkforceRows and presence envelope', () => {
  const rows = parseWorkforceRows({
    agents: [{ agent_id: 'levi', name: 'Levi', role: 'manager', state: 'available' }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].agent_id, 'levi');

  const presence = parsePresenceEnvelope({
    agents: [{ agent_id: 'levi', online: true, phase: 'available' }],
  });
  assert.equal(presence[0].online, true);
});

test('loadPairTokenFromEnv does not invent tokens', () => {
  const found = loadPairTokenFromEnv({
    KUROSHIO_PAIR_TOKEN: 'not-a-real-prefix',
    HOME: '/tmp/no-such-home-for-bb-test',
  });
  assert.equal(found, null);

  const ok = loadPairTokenFromEnv({
    KUROSHIO_PAIR_TOKEN: `${PAIR_PREFIX}unit-test-only`,
  });
  assert.ok(ok);
  assert.equal(ok?.source, 'env');
  assert.ok(ok?.token.startsWith(PAIR_PREFIX));
});
