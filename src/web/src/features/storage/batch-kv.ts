import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const BATCH_SESSION_TTL_MS = 86_400_000; // 24 hours TTL (matching VGO's expiration window)

export interface StoredBatchFile {
  index: number;
  transferId: string;
  name: string;
  size: number;
  mimeType?: string;
  status: 'pending' | 'transferring' | 'saved' | 'failed';
}

export interface StoredBatchSession {
  batchId: string;
  role: 'sender' | 'receiver';
  folderName?: string;
  completedIndices: number[];
  files: StoredBatchFile[];
  updatedAt: number;
}

interface BatchKvSchema extends DBSchema {
  'batch-sessions': {
    key: string;
    value: StoredBatchSession;
  };
}

export class BatchKvStore {
  private dbPromise: Promise<IDBPDatabase<BatchKvSchema>> | null = null;
  private memoryStore = new Map<string, StoredBatchSession>();

  constructor() {
    if (typeof indexedDB !== 'undefined') {
      try {
        this.dbPromise = openDB<BatchKvSchema>('peerdrop-kv', 1, {
          upgrade(db) {
            if (!db.objectStoreNames.contains('batch-sessions')) {
              db.createObjectStore('batch-sessions', { keyPath: 'batchId' });
            }
          }
        });
      } catch {
        this.dbPromise = null;
      }
    }
  }

  async saveBatchSession(session: StoredBatchSession): Promise<void> {
    const updated: StoredBatchSession = { ...session, updatedAt: Date.now() };
    if (this.dbPromise) {
      const db = await this.dbPromise;
      await db.put('batch-sessions', updated);
    } else {
      this.memoryStore.set(session.batchId, updated);
    }
  }

  async getBatchSession(batchId: string): Promise<StoredBatchSession | null> {
    let session: StoredBatchSession | undefined;
    if (this.dbPromise) {
      const db = await this.dbPromise;
      session = await db.get('batch-sessions', batchId);
    } else {
      session = this.memoryStore.get(batchId);
    }

    if (!session) return null;

    if (Date.now() - session.updatedAt > BATCH_SESSION_TTL_MS) {
      await this.removeBatchSession(batchId);
      return null;
    }

    return session;
  }

  async markFileCompleted(batchId: string, fileIndex: number): Promise<void> {
    const session = await this.getBatchSession(batchId);
    if (!session) return;

    if (!session.completedIndices.includes(fileIndex)) {
      session.completedIndices.push(fileIndex);
    }
    const targetFile = session.files.find(f => f.index === fileIndex);
    if (targetFile) {
      targetFile.status = 'saved';
    }
    await this.saveBatchSession(session);
  }

  async removeBatchSession(batchId: string): Promise<void> {
    if (this.dbPromise) {
      const db = await this.dbPromise;
      await db.delete('batch-sessions', batchId);
    } else {
      this.memoryStore.delete(batchId);
    }
  }

  async listActiveSessions(): Promise<StoredBatchSession[]> {
    let all: StoredBatchSession[] = [];
    if (this.dbPromise) {
      const db = await this.dbPromise;
      all = await db.getAll('batch-sessions');
    } else {
      all = Array.from(this.memoryStore.values());
    }

    const now = Date.now();
    const active: StoredBatchSession[] = [];
    for (const session of all) {
      if (now - session.updatedAt <= BATCH_SESSION_TTL_MS) {
        active.push(session);
      } else {
        await this.removeBatchSession(session.batchId);
      }
    }
    return active;
  }
}

export const batchKvStore = new BatchKvStore();
