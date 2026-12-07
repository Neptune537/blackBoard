import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));

test('firestore.rules enforces global default-deny catch-all first', () => {
  const catchAllIdx = rulesText.indexOf('match /{document=**}');
  const usersIdx = rulesText.indexOf('match /users/{userId}');
  assert.ok(catchAllIdx > 0, 'must declare default-deny catch-all');
  assert.ok(usersIdx > catchAllIdx, 'catch-all must appear before collection rules');
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
});

test('firestore.rules covers every collection declared in firebase-blueprint.json', () => {
  const paths = Object.keys(blueprint.firestore ?? {});
  assert.ok(paths.includes('/users/{userId}'));
  assert.ok(paths.includes('/users/{userId}/sessions/{sessionId}'));
  assert.match(rulesText, /match \/users\/\{userId\}/);
  assert.match(rulesText, /match \/sessions\/\{sessionId\}/);
});

test('Dirty Dozen security invariants are enforced verbatim in firestore.rules', () => {
  // 1 & 2: Verified email required
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  // 3 & 4: PII isolation on /users/{userId}
  assert.match(rulesText, /allow list: if false;/);
  // 5 & 6: Strict keys + no shadow fields
  assert.match(rulesText, /data\.keys\(\)\.hasAll\(/);
  assert.match(rulesText, /data\.keys\(\)\.hasOnly\(/);
  // 7: Path ID & string length limits matching blueprint
  assert.match(rulesText, /preferredAgentName\.size\(\) <= 32/);
  assert.match(rulesText, /displayName\.size\(\) <= 80/);
  // 8: Server timestamp enforcement
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  // 9: Immutable ownership & creation timestamps
  assert.match(rulesText, /incoming\(\)\.uid == existing\(\)\.uid/);
  assert.match(rulesText, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  // 10: Master Gate parent existence check on sessions
  assert.match(rulesText, /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);
  // 11: Terminal state locking for closed sessions
  assert.match(rulesText, /existing\(\)\.status != 'closed'/);
  // 12: Secure list query on sessions checks resource.data.ownerId
  assert.match(rulesText, /resource\.data\.ownerId == request\.auth\.uid/);
  // 13: Session allow get safely checks non-existent docs without null dereference
  assert.match(rulesText, /\(resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid\)/);
});
