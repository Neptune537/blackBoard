import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_OAUTH_CLIENT_ID = firebaseConfig.oAuthClientId || '';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeBlueprintString(
  raw: string | null | undefined,
  maxLength: number,
  fallback: string,
): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
  return cleaned || fallback;
}

function sanitizeHttpsPhotoUrl(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').trim().slice(0, 512);
  return /^https:\/\//i.test(cleaned) ? cleaned : '';
}

// Prevents background onAuthStateChanged from racing with an active signInWithPopup flow
let interactiveSignInCount = 0;

export function isInteractiveSignInInProgress(): boolean {
  return interactiveSignInCount > 0;
}

// Deduplicates simultaneous profile sync calls for the same UID so two callers never race on create
const inFlightProfileSync = new Map<string, Promise<{ preferredAgentName: string } | null>>();

export async function syncOperatorProfile(
  user: User,
  preferredAgentName: string,
): Promise<{ preferredAgentName: string } | null> {
  if (!user.uid || !user.email || !user.emailVerified || !VALID_ID_RE.test(user.uid)) {
    return null;
  }

  const existingPromise = inFlightProfileSync.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const docPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const safeDisplayName = sanitizeBlueprintString(
    user.displayName,
    80,
    user.email.split('@')[0] || 'Operator',
  );
  const safeEmail = sanitizeBlueprintString(user.email, 120, user.email);
  const safePhotoUrl = sanitizeHttpsPhotoUrl(user.photoURL);
  const safeAgentName = sanitizeBlueprintString(preferredAgentName, 32, 'Your Agent');

  const task = (async () => {
    try {
      return await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) {
          tx.set(ref, {
            uid: user.uid,
            email: safeEmail,
            displayName: safeDisplayName,
            photoURL: safePhotoUrl,
            preferredAgentName: safeAgentName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return { preferredAgentName: safeAgentName };
        }

        const existing = snap.data() as {
          email?: string;
          displayName?: string;
          photoURL?: string;
          preferredAgentName?: string;
        };
        const resolvedAgent =
          typeof existing?.preferredAgentName === 'string' && existing.preferredAgentName.trim()
            ? sanitizeBlueprintString(existing.preferredAgentName, 32, safeAgentName)
            : safeAgentName;

        // Skip no-op writes when profile fields are already up to date
        const unchanged =
          existing.email === safeEmail &&
          existing.displayName === safeDisplayName &&
          (existing.photoURL ?? '') === safePhotoUrl &&
          existing.preferredAgentName === resolvedAgent;

        if (!unchanged) {
          tx.update(ref, {
            email: safeEmail,
            displayName: safeDisplayName,
            photoURL: safePhotoUrl,
            preferredAgentName: resolvedAgent,
            updatedAt: serverTimestamp(),
          });
        }

        return { preferredAgentName: resolvedAgent };
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, docPath);
    } finally {
      inFlightProfileSync.delete(user.uid);
    }
  })();

  inFlightProfileSync.set(user.uid, task);
  return task;
}

export async function savePreferredAgentNameToProfile(
  user: User,
  preferredAgentName: string,
): Promise<void> {
  if (!user.uid || !user.emailVerified || !VALID_ID_RE.test(user.uid)) return;
  const docPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const safeAgentName = sanitizeBlueprintString(preferredAgentName, 32, 'Your Agent');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const existing = snap.data() as { preferredAgentName?: string };
    if (existing?.preferredAgentName === safeAgentName) return;
    await updateDoc(ref, {
      preferredAgentName: safeAgentName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function recordOperatorSessionMeta(
  user: User,
  sessionId: string,
  title: string,
  bridgeUrl: string,
): Promise<void> {
  if (
    !user.uid ||
    !user.emailVerified ||
    !VALID_ID_RE.test(user.uid) ||
    !VALID_ID_RE.test(sessionId)
  ) {
    return;
  }
  const safeUrl = bridgeUrl.trim().slice(0, 256);
  if (!/^https?:\/\//i.test(safeUrl)) return;
  const docPath = `users/${user.uid}/sessions/${sessionId}`;
  const userRef = doc(db, 'users', user.uid);
  const sessionRef = doc(db, 'users', user.uid, 'sessions', sessionId);
  try {
    await runTransaction(db, async (tx) => {
      const parentSnap = await tx.get(userRef);
      if (!parentSnap.exists()) return;
      const existingSnap = await tx.get(sessionRef);
      if (existingSnap.exists()) return;
      tx.set(sessionRef, {
        sessionId,
        ownerId: user.uid,
        title: sanitizeBlueprintString(title, 80, 'Blackboard Studio Session'),
        bridgeUrl: safeUrl,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export interface FirebaseGoogleSignInResult {
  user: User;
  firebaseIdToken: string;
  googleOAuthIdToken?: string;
}

export async function signInWithFirebaseGoogle(): Promise<FirebaseGoogleSignInResult> {
  interactiveSignInCount += 1;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const firebaseIdToken = await result.user.getIdToken();
    const oauthCred = GoogleAuthProvider.credentialFromResult(result);
    return {
      user: result.user,
      firebaseIdToken,
      googleOAuthIdToken: oauthCred?.idToken,
    };
  } finally {
    // Release lock on next macrotask so the immediate onAuthStateChanged callback sees it active
    window.setTimeout(() => {
      interactiveSignInCount = Math.max(0, interactiveSignInCount - 1);
    }, 1000);
  }
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export function subscribeToFirebaseAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}
