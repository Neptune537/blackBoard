import type {
  GenerativeCard,
  MemoryGraphEdge,
  MemoryGraphNode,
  QueuedOfflineCommand,
  SharedDocument,
  SketchStroke,
} from '../types/blackboard';

const DB_NAME = 'blackboard_local_first_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOT = 'workspace_snapshot';
const STORE_QUEUE = 'offline_commands';

export interface LocalCachedWorkspace {
  key: 'latest';
  strokes: SketchStroke[];
  documents: SharedDocument[];
  cards: GenerativeCard[];
  memoryNodes: MemoryGraphNode[];
  memoryEdges: MemoryGraphEdge[];
  savedAt: number;
}

function openLocalDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SNAPSHOT)) {
          db.createObjectStore(STORE_SNAPSHOT, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_QUEUE)) {
          db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLocalWorkspaceSnapshot(
  snapshot: Omit<LocalCachedWorkspace, 'key' | 'savedAt'>,
): Promise<void> {
  const payload: LocalCachedWorkspace = {
    key: 'latest',
    ...snapshot,
    savedAt: Date.now(),
  };

  const db = await openLocalDb();
  if (!db) {
    try {
      localStorage.setItem('bb_local_snapshot', JSON.stringify(payload));
    } catch {
      // Ignore quota issues in constrained sandboxes
    }
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_SNAPSHOT, 'readwrite');
      tx.objectStore(STORE_SNAPSHOT).put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadLocalWorkspaceSnapshot(): Promise<LocalCachedWorkspace | null> {
  const db = await openLocalDb();
  if (!db) {
    try {
      const raw = localStorage.getItem('bb_local_snapshot');
      return raw ? (JSON.parse(raw) as LocalCachedWorkspace) : null;
    } catch {
      return null;
    }
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_SNAPSHOT, 'readonly');
      const req = tx.objectStore(STORE_SNAPSHOT).get('latest');
      req.onsuccess = () => resolve((req.result as LocalCachedWorkspace) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveOfflineCommandQueue(commands: QueuedOfflineCommand[]): Promise<void> {
  const db = await openLocalDb();
  if (!db) {
    try {
      localStorage.setItem('bb_offline_queue', JSON.stringify(commands));
    } catch {
      // Ignore quota issues
    }
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      const store = tx.objectStore(STORE_QUEUE);
      store.clear();
      for (const cmd of commands) {
        store.put(cmd);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadOfflineCommandQueue(): Promise<QueuedOfflineCommand[]> {
  const db = await openLocalDb();
  if (!db) {
    try {
      const raw = localStorage.getItem('bb_offline_queue');
      return raw ? (JSON.parse(raw) as QueuedOfflineCommand[]) : [];
    } catch {
      return [];
    }
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_QUEUE).getAll();
      req.onsuccess = () => {
        const items = (req.result as QueuedOfflineCommand[]) || [];
        items.sort((a, b) => a.queuedAt - b.queuedAt);
        resolve(items);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}
