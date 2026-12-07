import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bridgeMessageToFeedCard,
  BRIDGE_INBOX_POLL_MS,
  createAgentBridgeClient,
  DEFAULT_AGENT_NAME,
  diffNewBridgeMessages,
  extractAuthSession,
  extractCreatedSession,
  formatAskAgentLabel,
  normalizeAgentName,
  normalizeBridgeMessages,
  normalizeBridgeUrl,
} from './agentBridge';

test('normalizeAgentName and formatAskAgentLabel handle defaults and custom names', () => {
  assert.equal(normalizeAgentName(''), DEFAULT_AGENT_NAME);
  assert.equal(normalizeAgentName('   '), DEFAULT_AGENT_NAME);
  assert.equal(normalizeAgentName('  Kuroshio   Prime  '), 'Kuroshio Prime');
  assert.equal(formatAskAgentLabel(''), 'Ask Your Agent');
  assert.equal(formatAskAgentLabel('Kuroshio'), 'Ask Kuroshio');
});

test('normalizeBridgeUrl trims trailing slashes and rejects unsafe protocols', () => {
  assert.equal(normalizeBridgeUrl('http://127.0.0.1:8787///'), 'http://127.0.0.1:8787');
  assert.equal(normalizeBridgeUrl(undefined), 'http://127.0.0.1:8787');
  assert.throws(() => normalizeBridgeUrl('javascript:alert(1)'));
  assert.throws(() => normalizeBridgeUrl('not-a-url'));
});

test('extractAuthSession and extractCreatedSession parse standard and wrapped bridge payloads', () => {
  const auth = extractAuthSession({
    session_token: 'sess_tok_abc123',
    agent_name: 'Kuroshio',
    user: { email: 'ops@studio.dev', name: 'Operator' },
  });
  assert.equal(auth.sessionToken, 'sess_tok_abc123');
  assert.equal(auth.email, 'ops@studio.dev');
  assert.equal(auth.agentName, 'Kuroshio');

  const sess = extractCreatedSession({
    data: { session_id: 'ses_9941', title: 'Blackboard', agent_name: 'Kuroshio' },
  });
  assert.equal(sess.sessionId, 'ses_9941');
  assert.equal(sess.title, 'Blackboard');
  assert.equal(sess.agentName, 'Kuroshio');
});

test('createAgentBridgeClient executes exact health -> GIS -> session -> messages Bearer wire flow', async () => {
  const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({
      url,
      method: init?.method || 'GET',
      auth: headers.get('Authorization'),
      body,
    });

    if (url.endsWith('/v1/auth/google/config')) {
      return new Response(
        JSON.stringify({
          google_client_id: '123456.apps.googleusercontent.com',
          agent_name: 'Kuroshio',
          status: 'ok',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/auth/google')) {
      return new Response(
        JSON.stringify({ session_token: 'live-bearer-token-1', email: 'maya@studio.dev' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/sessions')) {
      return new Response(JSON.stringify({ session_id: 'office-sess-42' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/v1/sessions/office-sess-42/messages')) {
      return new Response(
        JSON.stringify({
          messages: [
            { id: 'm1', role: 'user', content: 'Sync actuator notes' },
            { id: 'm2', role: 'assistant', content: 'Forwarded to Office Live :8899 inbox.' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  }) as typeof fetch;

  const client = createAgentBridgeClient('http://127.0.0.1:8787/', mockFetch);

  const health = await client.checkHealth();
  assert.equal(health.reachable, true);
  assert.equal(health.googleClientId, '123456.apps.googleusercontent.com');
  assert.equal(health.agentName, 'Kuroshio');

  const auth = await client.exchangeGoogleIdToken('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.sample');
  assert.equal(auth.sessionToken, 'live-bearer-token-1');

  const session = await client.createSession(auth.sessionToken, { title: 'Blackboard Studio' });
  assert.equal(session.sessionId, 'office-sess-42');

  const msgs = await client.sendMessage(
    auth.sessionToken,
    session.sessionId,
    'Sync actuator notes',
  );
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1].role, 'assistant');

  assert.equal(calls[1].url, 'http://127.0.0.1:8787/v1/auth/google');
  assert.deepEqual(calls[1].body, {
    id_token: 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.sample',
  });
  assert.equal(calls[2].url, 'http://127.0.0.1:8787/v1/sessions');
  assert.equal(calls[2].auth, 'Bearer live-bearer-token-1');
  assert.equal(calls[3].url, 'http://127.0.0.1:8787/v1/sessions/office-sess-42/messages');
  assert.equal(calls[3].auth, 'Bearer live-bearer-token-1');
});

test('normalizeBridgeMessages deduplicates IDs and extracts replies cleanly', () => {
  const result = normalizeBridgeMessages({
    messages: [
      { id: 'a', role: 'assistant', content: 'Ready on :8899' },
      { id: 'a', role: 'assistant', content: 'Ready on :8899' },
      { id: 'b', role: 'user', text: 'Ping Office Live' },
    ],
  });
  assert.equal(result.length, 2);
  assert.equal(result[1].content, 'Ping Office Live');
});

test('BRIDGE_INBOX_POLL_MS stays in the 1–2s ticking window', () => {
  assert.ok(BRIDGE_INBOX_POLL_MS >= 1000 && BRIDGE_INBOX_POLL_MS <= 2000);
});

test('bridgeMessageToFeedCard maps assistant turns into agent feed cards', () => {
  const card = bridgeMessageToFeedCard(
    { id: 'm9', role: 'assistant', content: 'Thermal FEA cleared', createdAt: 42 },
    'Kuroshio',
  );
  assert.equal(card.type, 'agent');
  assert.equal(card.role, 'assistant');
  assert.equal(card.source, 'bridge');
  assert.equal(card.bridgeMessageId, 'm9');
  assert.equal(card.agentName, 'Kuroshio');
  assert.match(card.title, /Kuroshio/);
});

test('diffNewBridgeMessages only returns unseen ids and can mark them', () => {
  const seen = new Set<string>(['m1']);
  const fresh = diffNewBridgeMessages(
    [
      { id: 'm1', role: 'user', content: 'old', createdAt: 1 },
      { id: 'm2', role: 'assistant', content: 'new', createdAt: 2 },
    ],
    seen,
    true,
  );
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].id, 'm2');
  assert.equal(seen.has('m2'), true);
});
