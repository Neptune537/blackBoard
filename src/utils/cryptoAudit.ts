import type { AuditLogEntry } from '../types/blackboard';

export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

export interface CanonicalGateSigningPayload {
  gateId: string;
  decision: 'approved' | 'modified' | 'rolled_back';
  payloadText: string;
  biometricVerified: boolean;
  nonce: string;
  timestamp: number;
}

/**
 * Produces deterministic canonical JSON for ECDSA signing and server verification.
 */
export function serializeGateSigningPayload(input: CanonicalGateSigningPayload): string {
  return JSON.stringify({
    biometricVerified: Boolean(input.biometricVerified),
    decision: input.decision,
    gateId: input.gateId,
    nonce: input.nonce,
    payloadText: input.payloadText,
    timestamp: input.timestamp,
  });
}

/**
 * Computes hex-encoded SHA-256 digest using Web Crypto (works identically in modern browsers and Node 22+).
 */
export async function sha256Hex(message: string): Promise<string> {
  const bytes = new TextEncoder().encode(message);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Serializes the immutable fields of an audit entry prior to hashing.
 */
export function canonicalAuditRecord(entry: Omit<AuditLogEntry, 'entryHash'>): string {
  return JSON.stringify({
    actorDeviceId: entry.actorDeviceId,
    biometricVerified: entry.biometricVerified,
    eventType: entry.eventType,
    id: entry.id,
    keyFingerprint: entry.keyFingerprint,
    prevHash: entry.prevHash,
    signature: entry.signature,
    summary: entry.summary,
    targetId: entry.targetId,
    timestamp: entry.timestamp,
  });
}

/**
 * Creates a new hash-chained audit ledger entry linked to the previous entry hash.
 */
export async function createChainedAuditEntry(
  input: Omit<AuditLogEntry, 'entryHash' | 'prevHash'>,
  prevHash: string = GENESIS_HASH,
): Promise<AuditLogEntry> {
  const partial: Omit<AuditLogEntry, 'entryHash'> = {
    ...input,
    prevHash,
  };
  const entryHash = await sha256Hex(canonicalAuditRecord(partial));
  return {
    ...partial,
    entryHash,
  };
}

/**
 * Verifies the entire hash chain from oldest entry (index 0) to newest.
 * Returns { valid: true } or the exact index where tampering or linkage breakage occurred.
 */
export async function verifyAuditChain(
  entries: AuditLogEntry[],
): Promise<{ valid: boolean; brokenIndex: number | null; reason?: string }> {
  let expectedPrev = GENESIS_HASH;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        brokenIndex: i,
        reason: `Broken prevHash link at entry ${i} (${entry.id})`,
      };
    }
    const { entryHash, ...rest } = entry;
    const recomputed = await sha256Hex(canonicalAuditRecord(rest));
    if (recomputed !== entryHash) {
      return {
        valid: false,
        brokenIndex: i,
        reason: `Hash mismatch (tampered payload) at entry ${i} (${entry.id})`,
      };
    }
    expectedPrev = entryHash;
  }
  return { valid: true, brokenIndex: null };
}

/**
 * Generates a short colon-delimited fingerprint from a JWK public key or raw string.
 */
export async function computeKeyFingerprint(publicKeyJson: string): Promise<string> {
  const hex = await sha256Hex(publicKeyJson);
  return hex
    .slice(0, 16)
    .toUpperCase()
    .match(/.{1,4}/g)!
    .join(':');
}
