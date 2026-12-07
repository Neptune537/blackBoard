import {
  computeKeyFingerprint,
  serializeGateSigningPayload,
  type CanonicalGateSigningPayload,
} from './cryptoAudit';

export interface PairedDeviceKey {
  deviceId: string;
  keyFingerprint: string;
  publicKeyJwk: JsonWebKey;
  privateKey: CryptoKey;
  algorithm: 'ECDSA-P256-SHA256';
  pairedAt: number;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Generates an ephemeral/enclave-bound ECDSA P-256 keypair via Web Crypto API.
 * The private key is kept non-extractable inside the browser crypto subsystem.
 */
export async function generateDeviceEnclaveKeypair(existingDeviceId?: string): Promise<PairedDeviceKey> {
  const keyPair = await window.crypto.subtle.generateKey(
    {
      name: 'ECDSA',
      namedCurve: 'P-256',
    },
    false, // non-extractable private key
    ['sign', 'verify'],
  );

  const publicKeyJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const keyFingerprint = await computeKeyFingerprint(JSON.stringify(publicKeyJwk));
  const deviceId =
    existingDeviceId ||
    `bb-device-${Math.random().toString(36).slice(2, 6)}-${Date.now().toString(36).slice(-4)}`;

  return {
    deviceId,
    keyFingerprint,
    publicKeyJwk,
    privateKey: keyPair.privateKey,
    algorithm: 'ECDSA-P256-SHA256',
    pairedAt: Date.now(),
  };
}

/**
 * Signs a permission gate approval/modification/rollback payload locally with the device private key.
 */
export async function signGateDecisionLocally(
  deviceKey: PairedDeviceKey,
  payload: CanonicalGateSigningPayload,
): Promise<{ canonical: string; signatureBase64: string }> {
  const canonical = serializeGateSigningPayload(payload);
  const encoded = new TextEncoder().encode(canonical);
  const signatureBuffer = await window.crypto.subtle.sign(
    {
      name: 'ECDSA',
      hash: { name: 'SHA-256' },
    },
    deviceKey.privateKey,
    encoded,
  );

  return {
    canonical,
    signatureBase64: arrayBufferToBase64(signatureBuffer),
  };
}

/**
 * Signs a device pairing registration challenge to prove possession of the private key.
 */
export async function signPairingChallenge(
  deviceKey: PairedDeviceKey,
  challenge: string,
): Promise<string> {
  const encoded = new TextEncoder().encode(challenge);
  const signatureBuffer = await window.crypto.subtle.sign(
    {
      name: 'ECDSA',
      hash: { name: 'SHA-256' },
    },
    deviceKey.privateKey,
    encoded,
  );
  return arrayBufferToBase64(signatureBuffer);
}
