import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceState } from '../types/blackboard';
import type { OperatorCredentialHash, StoredBridgeSession } from './bridgeServerCore';

export interface PersistedBlackboardSnapshot {
  version: 1;
  savedAt: number;
  workspace: WorkspaceState;
  bridgeSessions: StoredBridgeSession[];
  operatorCredential: OperatorCredentialHash | null;
}

/**
 * Resolves the persistence file path strictly inside the allowed base data directory,
 * guarding against path traversal.
 */
export function resolveConfinedStorePath(
  baseDir: string,
  fileName = 'blackboard-state.json',
): string {
  const safeName = path.basename(fileName);
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, safeName);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Persistence path escapes confined data directory.');
  }
  return resolved;
}

/**
 * Atomically persists workspace state and bridge sessions to disk (write temp + rename).
 * Never writes plaintext secrets or bearer tokens.
 */
export function savePersistedSnapshot(
  baseDir: string,
  snapshot: Omit<PersistedBlackboardSnapshot, 'version' | 'savedAt'>,
  fileName = 'blackboard-state.json',
): string {
  const targetPath = resolveConfinedStorePath(baseDir, fileName);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const payload: PersistedBlackboardSnapshot = {
    version: 1,
    savedAt: Date.now(),
    workspace: snapshot.workspace,
    bridgeSessions: snapshot.bridgeSessions,
    operatorCredential: snapshot.operatorCredential,
  };
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, targetPath);
  return targetPath;
}

/**
 * Loads the persisted workspace snapshot from disk if present and valid.
 */
export function loadPersistedSnapshot(
  baseDir: string,
  fileName = 'blackboard-state.json',
): PersistedBlackboardSnapshot | null {
  try {
    const targetPath = resolveConfinedStorePath(baseDir, fileName);
    if (!fs.existsSync(targetPath)) return null;
    const raw = fs.readFileSync(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedBlackboardSnapshot>;
    if (parsed.version !== 1 || !parsed.workspace || typeof parsed.workspace !== 'object') {
      return null;
    }
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      workspace: parsed.workspace as WorkspaceState,
      bridgeSessions: Array.isArray(parsed.bridgeSessions) ? parsed.bridgeSessions : [],
      operatorCredential:
        parsed.operatorCredential &&
        typeof parsed.operatorCredential.salt === 'string' &&
        typeof parsed.operatorCredential.hash === 'string'
          ? parsed.operatorCredential
          : null,
    };
  } catch {
    return null;
  }
}
