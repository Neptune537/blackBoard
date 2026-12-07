import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRadialGauge,
  deriveHudCoreState,
  formatHudClock,
} from './hudTelemetry';

test('computeRadialGauge clamps percentages and returns accurate stroke dash offsets', () => {
  const full = computeRadialGauge(100, 40);
  assert.equal(full.clampedPercent, 100);
  assert.equal(full.dashOffset, 0);

  const half = computeRadialGauge(50, 40);
  assert.equal(half.clampedPercent, 50);
  assert.ok(Math.abs(half.dashOffset - half.circumference / 2) < 0.05);

  const clamped = computeRadialGauge(145, 40);
  assert.equal(clamped.clampedPercent, 100);

  const negative = computeRadialGauge(-12, 40);
  assert.equal(negative.clampedPercent, 0);
  assert.equal(negative.dashOffset, negative.circumference);
});

test('deriveHudCoreState prioritizes offline, busy, pending gates, linked bridge, and nominal standby', () => {
  assert.equal(
    deriveHudCoreState({ isOffline: true, isBusy: true, pendingGates: 2, bridgeConnected: true }).state,
    'offline',
  );
  assert.equal(
    deriveHudCoreState({ isOffline: false, isBusy: true, pendingGates: 2, bridgeConnected: true }).state,
    'processing',
  );
  assert.equal(
    deriveHudCoreState({ isOffline: false, isBusy: false, pendingGates: 3, bridgeConnected: true }).state,
    'alert',
  );
  assert.equal(
    deriveHudCoreState({ isOffline: false, isBusy: false, pendingGates: 0, bridgeConnected: true }).state,
    'linked',
  );
  assert.equal(
    deriveHudCoreState({ isOffline: false, isBusy: false, pendingGates: 0, bridgeConnected: false }).state,
    'standby',
  );
});

test('formatHudClock outputs zero-padded 24-hour HH:MM:SS telemetry time', () => {
  const sample = new Date(2026, 11, 7, 9, 5, 3);
  assert.equal(formatHudClock(sample), '09:05:03');
});
