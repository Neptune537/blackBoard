import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadPersistedSnapshot,
  resolveConfinedStorePath,
  savePersistedSnapshot,
} from './workspacePersistence';
import type { WorkspaceState } from '../types/blackboard';

test('resolveConfinedStorePath strips traversal segments and stays inside baseDir', () => {
  const base = path.join(os.tmpdir(), 'bb-persist-base');
  const resolved = resolveConfinedStorePath(base, '../../etc/passwd');
  assert.equal(resolved, path.join(path.resolve(base), 'passwd'));
  assert.ok(resolved.startsWith(path.resolve(base) + path.sep));
});

test('savePersistedSnapshot and loadPersistedSnapshot round-trip workspace and sessions atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-store-test-'));
  try {
    const fakeWorkspace: WorkspaceState = {
      roomId: 'studio-alpha',
      projects: [],
      tickets: [],
      feedEvents: [],
      strokes: [],
      documents: [],
      avatars: [],
      backdropUrl: null,
      gates: [],
      missions: [],
      cards: [],
      auditLog: [],
    };
    savePersistedSnapshot(tmpDir, {
      workspace: fakeWorkspace,
      bridgeSessions: [
        {
          session_id: 'sess-live-1',
          title: 'Cursor Sync',
          workspace: 'blackboard',
          ownerSub: 'op-1',
          ownerEmail: 'ops@studio.dev',
          created_at: 1000,
          updated_at: 2000,
          messages: [{ id: 'm1', role: 'assistant', content: 'Tests green', created_at: 1500 }],
        },
      ],
      operatorCredential: { salt: 'abcd', hash: 'ef01', claimedAt: 1000 },
    });

    const loaded = loadPersistedSnapshot(tmpDir);
    assert.ok(loaded);
    assert.equal(loaded?.workspace.roomId, 'studio-alpha');
    assert.equal(loaded?.bridgeSessions.length, 1);
    assert.equal(loaded?.bridgeSessions[0].messages[0].content, 'Tests green');
    assert.equal(loaded?.operatorCredential?.salt, 'abcd');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
