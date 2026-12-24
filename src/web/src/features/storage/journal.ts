import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BlockRecord, JournalPort, TransferRecord } from './storage-types';
interface JournalSchema extends DBSchema {
  transfers: { key: string; value: TransferRecord };
  blocks: { key: [string, number]; value: BlockRecord };
}
export class IndexedDbJournal implements JournalPort {
  private database: Promise<IDBPDatabase<JournalSchema>>;
  constructor() {
    this.database = openDB<JournalSchema>('peerdrop-journal', 1, {
      upgrade(db) {
        db.createObjectStore('transfers', { keyPath: 'manifest.transferId' });
        db.createObjectStore('blocks', { keyPath: ['transferId', 'index'] });
      }
    });
  }
  async get(id: string) {
    return (await (await this.database).get('transfers', id)) ?? null;
  }
  async list() {
    return (await this.database).getAll('transfers');
  }
  async put(record: TransferRecord) {
    const durability =
      record.stage === 'verifying' || record.stage === 'exporting' ? 'relaxed' : 'strict';
    const tx = (await this.database).transaction('transfers', 'readwrite', {
      durability
    });
    await Promise.all([tx.store.put(record), tx.done]);
  }
  async block(id: string, index: number) {
    return (await (await this.database).get('blocks', [id, index])) ?? null;
  }
  commit(record: TransferRecord, block: BlockRecord) {
    return this.commitMany(record, [block]);
  }
  async commitMany(record: TransferRecord, blocks: BlockRecord[]) {
    const tx = (await this.database).transaction(['transfers', 'blocks'], 'readwrite', {
      durability: 'relaxed'
    });
    const done = tx.done;
    done.catch(() => {});
    try {
      const store = tx.objectStore('blocks');
      await Promise.all([
        tx.objectStore('transfers').put(record),
        ...blocks.map(block => store.put(block)),
        done
      ]);
    } catch (error) {
      try {
        tx.abort();
      } catch {}
      await done.catch(() => {});
      throw error;
    }
  }
  async rollback(record: TransferRecord) {
    const tx = (await this.database).transaction(['transfers', 'blocks'], 'readwrite', {
      durability: 'strict'
    });
    const done = tx.done;
    done.catch(() => {});
    try {
      await tx.objectStore('transfers').put(record);
      let cursor = await tx
        .objectStore('blocks')
        .openCursor(
          IDBKeyRange.bound(
            [record.manifest.transferId, record.checkpoint.nextBlockIndex],
            [record.manifest.transferId, Number.MAX_SAFE_INTEGER]
          )
        );
      while (cursor) {
        await cursor.delete();
        cursor = await cursor.continue();
      }
      await done;
    } catch (error) {
      try {
        tx.abort();
      } catch {}
      await done.catch(() => {});
      throw error;
    }
  }
  async remove(id: string) {
    const tx = (await this.database).transaction(['transfers', 'blocks'], 'readwrite', {
      durability: 'strict'
    });
    const done = tx.done;
    done.catch(() => {});
    try {
      await Promise.all([
        tx.objectStore('transfers').delete(id),
        tx.objectStore('blocks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])),
        done
      ]);
    } catch (error) {
      try {
        tx.abort();
      } catch {}
      await done.catch(() => {});
      throw error;
    }
  }
}
