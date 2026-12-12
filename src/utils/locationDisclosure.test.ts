import test from 'node:test';
import assert from 'node:assert/strict';
import {
  disclosedSectorSummary,
  filterDisclosedText,
  redactCrashLocationFields,
} from './locationDisclosure';

test('filterDisclosedText redacts lat/lon pairs under hidden policy', () => {
  const raw = 'Crash near 29.62450, -95.12345 during patrol';
  const filtered = filterDisclosedText(raw, 'hidden');
  assert.doesNotMatch(filtered, /29\.62450/);
  assert.match(filtered, /Undisclosed Sector|redacted/i);
});

test('disclosedSectorSummary hidden never leaks coordinates', () => {
  assert.equal(disclosedSectorSummary('hidden', '29.6N Clear Lake'), 'Undisclosed Sector');
  assert.equal(disclosedSectorSummary('sector', 'Clear Lake Sector'), 'Clear Lake Sector');
});

test('redactCrashLocationFields strips raw lat/lon keys', () => {
  const out = redactCrashLocationFields({
    disclosed_sector: 'Clear Lake',
    lat: 29.62,
    lon: -95.12,
  });
  assert.equal(out.disclosed_sector, 'Undisclosed Sector');
  assert.equal((out as { lat?: unknown }).lat, undefined);
  assert.equal((out as { lon?: unknown }).lon, undefined);
});
