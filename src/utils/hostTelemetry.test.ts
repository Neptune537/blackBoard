import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHonestHostTelemetry } from './hostTelemetry';

test('buildHonestHostTelemetry omits invented GPU/VRAM/mesh when no push', () => {
  const tel = buildHonestHostTelemetry({
    pushed: null,
    connectedPeers: 2,
    officeLive: false,
  });
  assert.equal(tel.telemetrySource, 'server_host');
  assert.equal(tel.liveStatus, 'local');
  assert.equal(tel.meshIp, undefined);
  assert.equal(tel.gpuPercent, undefined);
  assert.equal(tel.vramUsedGb, undefined);
  assert.equal(tel.vramTotalGb, undefined);
  assert.ok(tel.ramTotalGb > 0);
  assert.ok(tel.cpuPercent >= 0);
});

test('buildHonestHostTelemetry uses fresh push without inventing mesh IP', () => {
  const tel = buildHonestHostTelemetry({
    pushed: {
      hostName: 'atlas',
      cpuPercent: 40,
      ramUsedGb: 8,
      ramTotalGb: 32,
      gpuPercent: 55,
      vramUsedGb: 10,
      vramTotalGb: 24,
      receivedAt: Date.now(),
    },
    connectedPeers: 1,
    officeLive: true,
  });
  assert.equal(tel.telemetrySource, 'agent_push');
  assert.equal(tel.liveStatus, 'live_office');
  assert.equal(tel.gpuPercent, 55);
  assert.equal(tel.meshIp, undefined);
  assert.equal(tel.hostName, 'atlas');
});
