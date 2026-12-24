import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createBatchTransferSession } from './batch-transfer-session';
import { releaseExportLeases } from '../storage/export';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
import type { BatchOfferPermit, TransferPermit } from '../pairing/session-types';
import type { BatchSnapshot } from './batch-types';
import type { ResumeAvailableEntry } from './protocol-types';
import type { TransferDependencies } from './transfer-types';

class MockChannel extends EventTarget {
  peer?: MockChannel;
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 524288;
  binaryType = 'arraybuffer';
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('closed');
    const delivered = typeof data === 'string' ? data : data.slice(0);
    queueMicrotask(() =>
      this.peer?.dispatchEvent(new MessageEvent('message', { data: delivered }))
    );
  }
  close() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}

function createMockStorage() {
  const records = new Map<string, TransferRecord>();
  const api: StoragePort = {
    create: async manifest => {
      const rec: TransferRecord = {
        schemaVersion: 1,
        manifest,
        checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
        stage: 'transferring',
        updatedAt: 0,
        locator: `${manifest.transferId}.partial`
      };
      records.set(manifest.transferId, rec);
      return rec;
    },
    commitBlock: async () => ({ durableOffset: 0, nextBlockIndex: 0 }),
    verify: async () => true,
    get: async id => records.get(id) ?? null,
    getFile: async id => {
      const rec = records.get(id);
      return new File([new Uint8Array(rec?.manifest.size ?? 3)], rec?.manifest.name ?? 'file.bin');
    },
    setStage: async (id, stage) => {
      const rec = records.get(id)!;
      const updated = { ...rec, stage };
      records.set(id, updated);
      return updated;
    },
    setRemoteActor: async (id, remoteActorId) => {
      const updated = { ...records.get(id)!, remoteActorId };
      records.set(id, updated);
      return updated;
    },
    markSaved: async (id, savedFileName) => {
      const rec = records.get(id)!;
      const updated = { ...rec, stage: 'saved' as const, savedFileName };
      records.set(id, updated);
      return updated;
    },
    recover: async id => records.get(id)!,
    list: async () => Array.from(records.values()),
    close: async () => {},
    discard: async id => {
      records.delete(id);
    }
  };
  return { api, records };
}

function makeMemDirectory(opts: { closeFail?: boolean; delayRemoveMs?: number } = {}) {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    handle: {
      kind: 'directory',
      name: 'MemDir',
      async getFileHandle(name: string, options?: { create?: boolean }) {
        const existing = files.get(name);
        if (!existing && !options?.create) {
          throw new DOMException('Not found', 'NotFoundError');
        }
        if (!existing && options?.create) files.set(name, new Uint8Array(0));
        return {
          name,
          async createWritable() {
            const chunks: Uint8Array[] = [];
            return {
              async write(data: Uint8Array) {
                chunks.push(new Uint8Array(data));
              },
              async close() {
                if (opts.closeFail) throw new DOMException('Denied', 'NotAllowedError');
                const total = chunks.reduce((s, c) => s + c.byteLength, 0);
                const out = new Uint8Array(total);
                let off = 0;
                for (const c of chunks) {
                  out.set(c, off);
                  off += c.byteLength;
                }
                files.set(name, out);
              },
              async abort() {}
            };
          }
        };
      },
      async removeEntry(name: string) {
        if (opts.delayRemoveMs && opts.delayRemoveMs > 0) {
          await new Promise(r => setTimeout(r, opts.delayRemoveMs));
        }
        files.delete(name);
      }
    } as unknown as FileSystemDirectoryHandle
  };
}

function makeRealStorage(shaHash: (bytes: Uint8Array) => string) {
  const records = new Map<string, TransferRecord>();
  const blocks = new Map<string, Uint8Array[]>();
  const api: StoragePort = {
    create: async manifest => {
      const rec: TransferRecord = {
        schemaVersion: 1,
        manifest,
        checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
        stage: 'transferring',
        updatedAt: 0,
        locator: `${manifest.transferId}.partial`
      };
      records.set(manifest.transferId, rec);
      blocks.set(manifest.transferId, []);
      return rec;
    },
    commitBlock: async (id, index, bytes, expected) => {
      const actual = shaHash(bytes);
      if (actual !== expected) throw new Error('BLOCK_HASH_MISMATCH');
      const list = blocks.get(id)!;
      list[index] = bytes.slice();
      const rec = records.get(id)!;
      rec.checkpoint = {
        durableOffset: rec.checkpoint.durableOffset + bytes.length,
        nextBlockIndex: index + 1
      };
      return { ...rec.checkpoint };
    },
    verify: async (id, expected, computed) => {
      const rec = records.get(id)!;
      const full = Buffer.concat(blocks.get(id)!);
      const digest = computed ?? shaHash(full);
      const target = expected ?? rec.manifest.fullFileSha256 ?? digest;
      const valid = digest === target;
      rec.manifest = { ...rec.manifest, fullFileSha256: target };
      rec.stage = valid ? 'verified' : 'failed';
      return valid;
    },
    get: async id => records.get(id) ?? null,
    getFile: async id => {
      const rec = records.get(id)!;
      return new File([Buffer.concat(blocks.get(id)!)], rec.manifest.name);
    },
    setStage: async (id, stage) => {
      const rec = records.get(id)!;
      rec.stage = stage;
      return rec;
    },
    setRemoteActor: async (id, remoteActorId) => {
      const rec = records.get(id)!;
      rec.remoteActorId = remoteActorId;
      return rec;
    },
    markSaved: async (id, savedFileName) => {
      const rec = records.get(id)!;
      rec.stage = 'saved';
      rec.savedFileName = savedFileName;
      return rec;
    },
    recover: async id => records.get(id)!,
    list: async () => Array.from(records.values()),
    close: async () => {},
    discard: async id => {
      records.delete(id);
      blocks.delete(id);
    }
  };
  return { api, records };
}

function pairSessions(
  opts: {
    canChooseDirectory?: () => boolean;
    chooseDirectory?: () => Promise<FileSystemDirectoryHandle | null>;
    storage?: StoragePort;
    onBatchState?: (s: BatchSnapshot) => void;
    onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
    onContinueInterrupted?: (id: string) => void;
    onResumeSaved?: (id: string) => void;
  } = {}
) {
  const epoch = randomUUID(),
    sessionId = randomUUID(),
    owner = randomUUID(),
    guest = randomUUID();
  const chA = new MockChannel(),
    chB = new MockChannel();
  chA.peer = chB;
  chB.peer = chA;
  const senderStorage = createMockStorage(),
    receiverStorage = createMockStorage();
  const dir = {
    kind: 'directory',
    name: 'Target',
    getFileHandle: async (name: string) => ({
      name,
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
        abort: async () => {}
      })
    })
  } as unknown as FileSystemDirectoryHandle;

  let senderSession!: ReturnType<typeof createBatchTransferSession>;
  let receiverSession!: ReturnType<typeof createBatchTransferSession>;

  senderSession = createBatchTransferSession({
    channel: chA as unknown as RTCDataChannel,
    epoch,
    identity: { sessionId, localActorId: owner, remoteActorId: guest, role: 'owner' },
    storage: senderStorage.api,
    maxMessageBytes: 16384,
    canChooseDirectory: () => true,
    chooseDirectory: async () => dir,
    canAuthorize: () => true,
    authorizeFile: async transferId => {
      const p: TransferPermit = {
        permitId: randomUUID(),
        sessionId,
        senderId: owner,
        receiverId: guest,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      receiverSession.engine.onPermit(p);
      return p;
    },
    authorizeBatch: async batchId => {
      const p: BatchOfferPermit = {
        permitId: randomUUID(),
        batchId,
        sessionId,
        senderId: owner,
        receiverId: guest,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      receiverSession.batch.onPermit(p);
      return p;
    }
  });

  receiverSession = createBatchTransferSession({
    channel: chB as unknown as RTCDataChannel,
    epoch,
    identity: { sessionId, localActorId: guest, remoteActorId: owner, role: 'guest' },
    storage: receiverStorage.api,
    maxMessageBytes: 16384,
    canChooseDirectory: opts.canChooseDirectory ?? (() => true),
    chooseDirectory: opts.chooseDirectory ?? (async () => dir),
    canAuthorize: () => true,
    authorizeFile: async transferId => {
      const p: TransferPermit = {
        permitId: randomUUID(),
        sessionId,
        senderId: guest,
        receiverId: owner,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      senderSession.engine.onPermit(p);
      return p;
    },
    authorizeBatch: async batchId => {
      const p: BatchOfferPermit = {
        permitId: randomUUID(),
        batchId,
        sessionId,
        senderId: guest,
        receiverId: owner,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      senderSession.batch.onPermit(p);
      return p;
    },
    onBatchState: opts.onBatchState,
    onResumeAvailable: opts.onResumeAvailable,
    onContinueInterrupted: opts.onContinueInterrupted,
    onResumeSaved: opts.onResumeSaved
  });

  return {
    epoch,
    sessionId,
    owner,
    guest,
    senderSession,
    receiverSession,
    senderStorage,
    receiverStorage
  };
}

describe('batch-transfer-session', () => {
  beforeEach(() => {
    vi.stubGlobal('document', {
      body: { append: vi.fn() },
      createElement: () => ({ href: '', download: '', click: vi.fn(), remove: vi.fn() })
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-download');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    releaseExportLeases();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('exports_mobile_download_started_on_verified_batch_item', async () => {
    const p = pairSessions({ canChooseDirectory: () => false });
    await p.receiverSession.engine.waitForProtocol();

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID(),
      id2 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [
        { transferId: id1, name: 'mobile1.bin', size: 3 },
        { transferId: id2, name: 'mobile2.bin', size: 3 }
      ]
    });
    await p.receiverSession.batch.accept();

    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'mobile1.bin',
      mimeType: '',
      lastModified: 1
    });
    await p.receiverStorage.api.setStage(id1, 'verified');
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 3, nextBlockIndex: 1 };

    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'verified',
      bytesQueued: 3,
      bytesReceived: 3,
      durableOffset: 3,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(p.receiverSession.batch.snapshot?.currentIndex).toBe(1));
    await vi.waitFor(() =>
      expect(p.receiverStorage.records.get(id1)?.stage).toBe('export-pending')
    );

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('standalone_resume_save_completes_without_corrupting_earlier_finished_batch', async () => {
    const onResumeSaved = vi.fn();
    const p = pairSessions({ canChooseDirectory: () => false, onResumeSaved });
    await p.receiverSession.engine.waitForProtocol();

    // Complete a 1-file batch
    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'done.bin', size: 3 }]
    });
    await p.receiverSession.batch.accept();
    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'done.bin',
      mimeType: '',
      lastModified: 1
    });
    await p.receiverStorage.api.setStage(id1, 'verified');
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 3, nextBlockIndex: 1 };
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'verified',
      bytesQueued: 3,
      bytesReceived: 3,
      durableOffset: 3,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(p.receiverSession.batch.snapshot?.stage).toBe('done'));

    // Now perform a standalone resume save on mobile
    const idStandalone = randomUUID();
    const rec: TransferRecord = {
      schemaVersion: 1,
      manifest: {
        protocolVersion: 2,
        transferId: idStandalone,
        size: 2 * 1048576,
        fastFingerprint: 'b'.repeat(64),
        integrityBlockSize: 1048576,
        name: 'standalone.bin',
        mimeType: '',
        lastModified: 1
      },
      checkpoint: { durableOffset: 1048576, nextBlockIndex: 1 },
      stage: 'paused',
      updatedAt: Date.now(),
      locator: `${idStandalone}.partial`
    };
    await p.receiverStorage.api.create(rec.manifest);
    p.receiverStorage.records.get(idStandalone)!.checkpoint = {
      durableOffset: 1048576,
      nextBlockIndex: 1
    };
    await p.receiverSession.batch.resumeRecord(rec);

    await p.receiverStorage.api.setStage(idStandalone, 'verified');
    p.receiverStorage.records.get(idStandalone)!.checkpoint = {
      durableOffset: 2 * 1048576,
      nextBlockIndex: 2
    };
    p.receiverSession.batch.onFileProgress({
      transferId: idStandalone,
      stage: 'verified',
      bytesQueued: 2 * 1048576,
      bytesReceived: 2 * 1048576,
      durableOffset: 2 * 1048576,
      totalBytes: 2 * 1048576,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(onResumeSaved).toHaveBeenCalledWith(idStandalone));
    expect(p.receiverSession.batch.snapshot?.stage).toBe('done');

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('forwards_onResumeAvailable_and_onContinueInterrupted', async () => {
    const onResumeAvailable = vi.fn();
    const onContinueInterrupted = vi.fn();
    const p = pairSessions({
      canChooseDirectory: () => false,
      onResumeAvailable,
      onContinueInterrupted
    });
    await p.senderSession.engine.waitForProtocol();

    const available = [
      { transferId: randomUUID(), name: 'partial.bin', size: 2048, durableOffset: 1024 }
    ];
    p.senderSession.engine.sendResumeAvailable(available);
    await vi.waitFor(() => expect(onResumeAvailable).toHaveBeenCalledWith(available));

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'interrupted.bin', size: 1024 }]
    });
    await p.receiverSession.batch.accept();
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'failed',
      bytesQueued: 512,
      bytesReceived: 512,
      durableOffset: 512,
      totalBytes: 1024,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_CONTINUE',
      epoch: p.epoch,
      batchId,
      index: 0
    });
    expect(onContinueInterrupted).toHaveBeenCalledExactlyOnceWith(id1);

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('batch_cancel_false_discards_stopped_or_verified_partial_record_from_storage', async () => {
    const p = pairSessions();
    await p.receiverSession.engine.waitForProtocol();

    const batchId = randomUUID(),
      permitId = randomUUID(),
      id1 = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId,
      batchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId,
      permitId,
      entries: [{ transferId: id1, name: 'discard-me.bin', size: 3 }]
    });
    await p.receiverSession.batch.accept();

    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: id1,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'discard-me.bin',
      mimeType: '',
      lastModified: 1
    });
    p.receiverStorage.records.get(id1)!.checkpoint = { durableOffset: 2, nextBlockIndex: 0 };
    p.receiverSession.batch.onFileProgress({
      transferId: id1,
      stage: 'failed',
      bytesQueued: 2,
      bytesReceived: 2,
      durableOffset: 2,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    expect(p.receiverSession.batch.snapshot?.stage).toBe('stopped');
    expect(await p.receiverStorage.api.get(id1)).not.toBeNull();

    await p.receiverSession.batch.cancel(false);
    expect(await p.receiverStorage.api.get(id1)).toBeNull();

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('streams_file_to_directory_during_transfer_without_post_receive_getFile_copy_and_recovers_on_close_failure', async () => {
    const { createHash } = await import('node:crypto');
    const makeDir = (closeFail = false) => {
      const files = new Map<string, Uint8Array>();
      return {
        files,
        handle: {
          kind: 'directory',
          name: 'RealDir',
          async getFileHandle(name: string, options?: { create?: boolean }) {
            const existing = files.get(name);
            if (!existing && !options?.create) {
              throw new DOMException('Not found', 'NotFoundError');
            }
            if (!existing && options?.create) files.set(name, new Uint8Array(0));
            return {
              name,
              async createWritable() {
                const chunks: Uint8Array[] = [];
                return {
                  async write(data: Uint8Array) {
                    chunks.push(new Uint8Array(data));
                  },
                  async close() {
                    if (closeFail) throw new DOMException('Denied', 'NotAllowedError');
                    const total = chunks.reduce((s, c) => s + c.byteLength, 0);
                    const out = new Uint8Array(total);
                    let off = 0;
                    for (const c of chunks) {
                      out.set(c, off);
                      off += c.byteLength;
                    }
                    files.set(name, out);
                  },
                  async abort() {}
                };
              }
            };
          },
          async removeEntry(name: string) {
            files.delete(name);
          }
        } as unknown as FileSystemDirectoryHandle
      };
    };

    const epoch = randomUUID(),
      sessionId = randomUUID(),
      owner = randomUUID(),
      guest = randomUUID();
    const chA = new MockChannel(),
      chB = new MockChannel();
    chA.peer = chB;
    chB.peer = chA;

    const makeRealStorage = () => {
      const records = new Map<string, TransferRecord>();
      const blocks = new Map<string, Uint8Array[]>();
      const api: StoragePort = {
        create: async manifest => {
          const rec: TransferRecord = {
            schemaVersion: 1,
            manifest,
            checkpoint: { durableOffset: 0, nextBlockIndex: 0 },
            stage: 'transferring',
            updatedAt: 0,
            locator: `${manifest.transferId}.partial`
          };
          records.set(manifest.transferId, rec);
          blocks.set(manifest.transferId, []);
          return rec;
        },
        commitBlock: async (id, index, bytes, expected) => {
          const actual = createHash('sha256').update(bytes).digest('hex');
          if (actual !== expected) throw new Error('BLOCK_HASH_MISMATCH');
          const list = blocks.get(id)!;
          list[index] = bytes.slice();
          const rec = records.get(id)!;
          rec.checkpoint = {
            durableOffset: rec.checkpoint.durableOffset + bytes.length,
            nextBlockIndex: index + 1
          };
          return { ...rec.checkpoint };
        },
        verify: async (id, expected, computed) => {
          const rec = records.get(id)!;
          const full = Buffer.concat(blocks.get(id)!);
          const digest = computed ?? createHash('sha256').update(full).digest('hex');
          const target = expected ?? rec.manifest.fullFileSha256 ?? digest;
          const valid = digest === target;
          rec.manifest = { ...rec.manifest, fullFileSha256: target };
          rec.stage = valid ? 'verified' : 'failed';
          return valid;
        },
        get: async id => records.get(id) ?? null,
        getFile: async id => {
          const rec = records.get(id)!;
          return new File([Buffer.concat(blocks.get(id)!)], rec.manifest.name);
        },
        setStage: async (id, stage) => {
          const rec = records.get(id)!;
          rec.stage = stage;
          return rec;
        },
        setRemoteActor: async (id, remoteActorId) => {
          const rec = records.get(id)!;
          rec.remoteActorId = remoteActorId;
          return rec;
        },
        markSaved: async (id, savedFileName) => {
          const rec = records.get(id)!;
          rec.stage = 'saved';
          rec.savedFileName = savedFileName;
          return rec;
        },
        recover: async id => records.get(id)!,
        list: async () => Array.from(records.values()),
        close: async () => {},
        discard: async id => {
          records.delete(id);
          blocks.delete(id);
        }
      };
      return { api, records };
    };

    const senderStorage = makeRealStorage();
    const receiverStorage = makeRealStorage();
    const getFileSpy = vi.spyOn(receiverStorage.api, 'getFile');
    const dir1 = makeDir(false);
    const dir2 = makeDir(true);
    const dir3 = makeDir(false);
    let chosenDir = dir1.handle;

    let senderSession!: ReturnType<typeof createBatchTransferSession>;
    let receiverSession!: ReturnType<typeof createBatchTransferSession>;

    senderSession = createBatchTransferSession({
      channel: chA as unknown as RTCDataChannel,
      epoch,
      identity: { sessionId, localActorId: owner, remoteActorId: guest, role: 'owner' },
      storage: senderStorage.api,
      maxMessageBytes: 65536,
      canChooseDirectory: () => true,
      chooseDirectory: async () => dir1.handle,
      canAuthorize: () => true,
      authorizeFile: async transferId => {
        const p: TransferPermit = {
          permitId: randomUUID(),
          sessionId,
          senderId: owner,
          receiverId: guest,
          transferId,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        receiverSession.engine.onPermit(p);
        return p;
      },
      authorizeBatch: async batchId => {
        const p: BatchOfferPermit = {
          permitId: randomUUID(),
          batchId,
          sessionId,
          senderId: owner,
          receiverId: guest,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        receiverSession.batch.onPermit(p);
        return p;
      }
    });

    receiverSession = createBatchTransferSession({
      channel: chB as unknown as RTCDataChannel,
      epoch,
      identity: { sessionId, localActorId: guest, remoteActorId: owner, role: 'guest' },
      storage: receiverStorage.api,
      maxMessageBytes: 65536,
      canChooseDirectory: () => true,
      chooseDirectory: async () => chosenDir,
      canAuthorize: () => true,
      authorizeFile: async transferId => {
        const p: TransferPermit = {
          permitId: randomUUID(),
          sessionId,
          senderId: guest,
          receiverId: owner,
          transferId,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        senderSession.engine.onPermit(p);
        return p;
      },
      authorizeBatch: async batchId => {
        const p: BatchOfferPermit = {
          permitId: randomUUID(),
          batchId,
          sessionId,
          senderId: guest,
          receiverId: owner,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        senderSession.batch.onPermit(p);
        return p;
      }
    });

    await senderSession.engine.waitForProtocol();

    // 1. Live streaming transfer skips post-receive getFile() copy
    const payload = new Uint8Array(1048576 + 17).fill(77);
    const expectedSha = createHash('sha256').update(payload).digest('hex');
    await senderSession.batch.offer([new File([payload], 'streamed.bin')]);
    await vi.waitFor(() => expect(receiverSession.batch.snapshot?.stage).toBe('awaiting-consent'));
    await receiverSession.batch.accept();
    await vi.waitFor(() => expect(senderSession.batch.snapshot?.stage).toBe('done'), {
      timeout: 5000
    });
    expect(getFileSpy).not.toHaveBeenCalled();
    expect(createHash('sha256').update(dir1.files.get('streamed.bin')!).digest('hex')).toBe(
      expectedSha
    );

    // 2. Close failure keeps OPFS verified copy and retrySave() recovers via dir3
    chosenDir = dir2.handle;
    await senderSession.batch.offer([new File([payload], 'retry.bin')]);
    await vi.waitFor(() => expect(receiverSession.batch.snapshot?.stage).toBe('awaiting-consent'));
    await receiverSession.batch.accept();
    await vi.waitFor(() => expect(receiverSession.batch.snapshot?.stage).toBe('stopped'), {
      timeout: 5000
    });
    expect(dir2.files.has('retry.bin')).toBe(false);

    chosenDir = dir3.handle;
    await receiverSession.batch.retrySave();
    await vi.waitFor(() => expect(senderSession.batch.snapshot?.stage).toBe('done'), {
      timeout: 5000
    });
    expect(createHash('sha256').update(dir3.files.get('retry.bin')!).digest('hex')).toBe(
      expectedSha
    );

    senderSession.dispose();
    receiverSession.dispose();
  });

  it('standalone_resume_ignores_stale_completed_batch_directory_and_slow_abort_does_not_cause_collision_rename', async () => {
    const dir1 = makeMemDirectory();
    const dir2 = makeMemDirectory({ delayRemoveMs: 40 });
    const p = pairSessions({ chooseDirectory: async () => dir1.handle });
    await p.senderSession.engine.waitForProtocol();

    // Complete a batch first so batch.view.stage === 'done' retains dir1 for preview
    const b1 = randomUUID(),
      perm1 = randomUUID(),
      idDone = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId: perm1,
      batchId: b1,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10_000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId: b1,
      permitId: perm1,
      entries: [{ transferId: idDone, name: 'done.bin', size: 3 }]
    });
    await p.receiverSession.batch.accept();
    await p.receiverStorage.api.create({
      protocolVersion: 2,
      transferId: idDone,
      size: 3,
      fastFingerprint: 'a'.repeat(64),
      integrityBlockSize: 1048576,
      name: 'done.bin',
      mimeType: '',
      lastModified: 1
    });
    await p.receiverStorage.api.setStage(idDone, 'verified');
    p.receiverStorage.records.get(idDone)!.checkpoint = { durableOffset: 3, nextBlockIndex: 1 };
    p.receiverSession.batch.onFileProgress({
      transferId: idDone,
      stage: 'verified',
      bytesQueued: 3,
      bytesReceived: 3,
      durableOffset: 3,
      totalBytes: 3,
      bytesPerSecond: null,
      etaSeconds: null,
      updatedAt: Date.now()
    });
    await vi.waitFor(() => expect(p.receiverSession.batch.snapshot?.stage).toBe('done'));
    expect(p.receiverSession.batch.currentDirectory).toBe(dir1.handle);

    // Start standalone resume into dir2 (must NOT inherit dir1!)
    const resumeId = randomUUID();
    const rec: TransferRecord = {
      schemaVersion: 1,
      manifest: {
        protocolVersion: 2,
        transferId: resumeId,
        size: 2 * 1048576,
        fastFingerprint: 'b'.repeat(64),
        integrityBlockSize: 1048576,
        name: 'resumed.bin',
        mimeType: '',
        lastModified: 1
      },
      checkpoint: { durableOffset: 1048576, nextBlockIndex: 1 },
      stage: 'paused',
      updatedAt: Date.now(),
      locator: `${resumeId}.partial`
    };
    await p.receiverStorage.api.create(rec.manifest);
    p.receiverStorage.records.get(resumeId)!.checkpoint = {
      durableOffset: 1048576,
      nextBlockIndex: 1
    };
    await p.receiverSession.batch.resumeRecord(rec, { directory: dir2.handle });
    expect(p.receiverSession.batch.currentDirectory).toBe(dir2.handle);

    // Cancel active batch while liveA is registered in liveExports and slow removeEntry runs
    const openLiveExport = (p.receiverSession.engine as unknown as { deps: TransferDependencies })
      .deps.openLiveExport!;
    const liveA = await openLiveExport(rec.manifest, 1048576);
    expect(liveA?.savedFileName).toBe('resumed.bin');
    expect(liveA?.directory).toBe(dir2.handle);
    expect(dir1.files.has('resumed.bin')).toBe(false);

    // Abort liveA (slow removeEntry 40ms) without awaiting, then immediately open again
    void liveA!.abort();
    const liveB = await openLiveExport(rec.manifest, 1048576);
    expect(liveB?.savedFileName).toBe('resumed.bin');
    expect(liveB?.directory).toBe(dir2.handle);

    // Triggering batch.cancel(true) while liveB is registered in liveExports must resolve without deadlock
    const cancelBatchId = randomUUID(),
      cancelPermId = randomUUID();
    p.receiverSession.batch.onPermit({
      permitId: cancelPermId,
      batchId: cancelBatchId,
      sessionId: p.sessionId,
      senderId: p.owner,
      receiverId: p.guest,
      expiresAt: new Date(Date.now() + 10_000).toISOString()
    });
    p.receiverSession.batch.onControl({
      type: 'BATCH_OFFER',
      epoch: p.epoch,
      batchId: cancelBatchId,
      permitId: cancelPermId,
      entries: [{ transferId: resumeId, name: 'resumed.bin', size: 2 * 1048576 }]
    });
    await p.receiverSession.batch.accept();
    await p.receiverSession.batch.cancel(true);
    const liveC = await openLiveExport(rec.manifest, 1048576);
    expect(liveC?.savedFileName).toBe('resumed.bin');
    await liveC?.abort();

    p.senderSession.dispose();
    p.receiverSession.dispose();
  });

  it('retries_markSaved_without_duplicate_file_when_markSaved_fails_after_live_finalize', async () => {
    const { createHash } = await import('node:crypto');
    const shaHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const dir = makeMemDirectory();

    const epoch = randomUUID(),
      sessionId = randomUUID(),
      owner = randomUUID(),
      guest = randomUUID();
    const chA = new MockChannel(),
      chB = new MockChannel();
    chA.peer = chB;
    chB.peer = chA;

    const receiverStorage = makeRealStorage(shaHash);
    let failMarkSavedOnce = true;
    const origMarkSaved = receiverStorage.api.markSaved;
    receiverStorage.api.markSaved = async (id, savedName) => {
      if (failMarkSavedOnce) {
        failMarkSavedOnce = false;
        throw new Error('IDB_TEMP_FAILURE');
      }
      return origMarkSaved(id, savedName);
    };

    const payload = new Uint8Array(64).fill(31);
    const sha = shaHash(payload);
    const senderStorage = makeRealStorage(shaHash);
    let senderSession!: ReturnType<typeof createBatchTransferSession>;
    let receiverSession!: ReturnType<typeof createBatchTransferSession>;

    senderSession = createBatchTransferSession({
      channel: chA as unknown as RTCDataChannel,
      epoch,
      identity: { sessionId, localActorId: owner, remoteActorId: guest, role: 'owner' },
      storage: senderStorage.api,
      maxMessageBytes: 65536,
      canChooseDirectory: () => false,
      chooseDirectory: async () => null,
      canAuthorize: () => true,
      authorizeFile: async transferId => {
        const p: TransferPermit = {
          permitId: randomUUID(),
          sessionId,
          senderId: owner,
          receiverId: guest,
          transferId,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        receiverSession.engine.onPermit(p);
        return p;
      },
      authorizeBatch: async batchId => {
        const p: BatchOfferPermit = {
          permitId: randomUUID(),
          batchId,
          sessionId,
          senderId: owner,
          receiverId: guest,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        receiverSession.batch.onPermit(p);
        return p;
      }
    });
    receiverSession = createBatchTransferSession({
      channel: chB as unknown as RTCDataChannel,
      epoch,
      identity: { sessionId, localActorId: guest, remoteActorId: owner, role: 'guest' },
      storage: receiverStorage.api,
      maxMessageBytes: 65536,
      canChooseDirectory: () => true,
      chooseDirectory: async () => dir.handle,
      canAuthorize: () => true,
      authorizeFile: async transferId => {
        const p: TransferPermit = {
          permitId: randomUUID(),
          sessionId,
          senderId: guest,
          receiverId: owner,
          transferId,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        senderSession.engine.onPermit(p);
        return p;
      },
      authorizeBatch: async batchId => {
        const p: BatchOfferPermit = {
          permitId: randomUUID(),
          batchId,
          sessionId,
          senderId: guest,
          receiverId: owner,
          expiresAt: new Date(Date.now() + 10_000).toISOString()
        };
        senderSession.batch.onPermit(p);
        return p;
      }
    });
    await senderSession.engine.waitForProtocol();

    await senderSession.batch.offer([new File([payload], 'dedupe.bin')]);
    await vi.waitFor(() => expect(receiverSession.batch.snapshot?.stage).toBe('awaiting-consent'));
    await receiverSession.batch.accept();
    await vi.waitFor(() => expect(receiverSession.batch.snapshot?.stage).toBe('stopped'), {
      timeout: 5000
    });

    await receiverSession.batch.retrySave();
    await vi.waitFor(() => expect(senderSession.batch.snapshot?.stage).toBe('done'), {
      timeout: 5000
    });
    expect([...dir.files.keys()]).toEqual(['dedupe.bin']);
    expect(shaHash(dir.files.get('dedupe.bin')!)).toBe(sha);

    senderSession.dispose();
    receiverSession.dispose();
  });
});
