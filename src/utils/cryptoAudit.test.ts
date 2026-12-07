import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GENESIS_HASH,
  computeKeyFingerprint,
  createChainedAuditEntry,
  serializeGateSigningPayload,
  verifyAuditChain,
} from './cryptoAudit';

test('serializeGateSigningPayload produces stable canonical string', () => {
  const a = serializeGateSigningPayload({
    gateId: 'gate-42',
    decision: 'approved',
    payloadText: 'terraform apply -auto-approve',
    biometricVerified: true,
    nonce: 'nonce-1',
    timestamp: 1700000000,
  });
  const b = serializeGateSigningPayload({
    timestamp: 1700000000,
    nonce: 'nonce-1',
    biometricVerified: true,
    payloadText: 'terraform apply -auto-approve',
    decision: 'approved',
    gateId: 'gate-42',
  });
  assert.equal(a, b);
});

test('hash-chained audit log validates intact chain and catches tampering', async () => {
  const first = await createChainedAuditEntry(
    {
      id: 'aud-1',
      timestamp: 1000,
      eventType: 'device_paired',
      actorDeviceId: 'dev-alpha',
      keyFingerprint: 'A1B2:C3D4:E5F6:7890',
      targetId: 'host-01',
      summary: 'Paired mobile enclave key',
      signature: 'sig-1',
      biometricVerified: false,
    },
    GENESIS_HASH,
  );

  const second = await createChainedAuditEntry(
    {
      id: 'aud-2',
      timestamp: 2000,
      eventType: 'gate_approved',
      actorDeviceId: 'dev-alpha',
      keyFingerprint: 'A1B2:C3D4:E5F6:7890',
      targetId: 'gate-1',
      summary: 'Approved production push',
      signature: 'sig-2',
      biometricVerified: true,
    },
    first.entryHash,
  );

  const validCheck = await verifyAuditChain([first, second]);
  assert.equal(validCheck.valid, true);
  assert.equal(validCheck.brokenIndex, null);

  // Tamper with summary of first entry
  const tamperedFirst = { ...first, summary: 'Tampered summary' };
  const tamperedCheck = await verifyAuditChain([tamperedFirst, second]);
  assert.equal(tamperedCheck.valid, false);
  assert.equal(tamperedCheck.brokenIndex, 0);
});

test('computeKeyFingerprint returns formatted 4x4 hex fingerprint', async () => {
  const fp = await computeKeyFingerprint('{"kty":"EC","crv":"P-256","x":"abc","y":"def"}');
  assert.match(fp, /^[0-9A-F]{4}:[0-9A-F]{4}:[0-9A-F]{4}:[0-9A-F]{4}$/);
});
