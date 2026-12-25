/**
 * Bug condition exploration tests (bugfix spec `android-wifi-transfer-reliability`, tasks 2.1 and 2.2).
 *
 * Both scenarios interrupt a receive after 2 committed 1 MiB blocks, then open a new DataChannel and
 * start a new receiver transfer runtime against the same durable storage and the same remote actor.
 *
 * 2.1 (defect 1.1, Requirement 2.1): the new runtime starts while signaling authority is down
 * (`canSignal = false`). Authority then comes back. The fixed receiver retries the auto-resume and
 * sends exactly one `RESUME_OFFER` at 2 MiB. On unfixed code `runStartupAutoResume` consumes the
 * one-shot interrupted marker, `resumeRecord` throws `CONTROL_UNAVAILABLE`, and nothing retries.
 *
 * 2.2 (defect 1.2, Requirement 2.2): the tab reloads or the session cache is reset, so the new
 * runtime gets a fresh `SessionFileCache` with no interrupted marker. Authority is available from the
 * start. The fixed receiver selects the record from durable storage and sends one `RESUME_OFFER` at
 * 2 MiB without user action. On unfixed code only `RESUME_AVAILABLE` is sent (manual "Continue").
 *
 * These tests encode the expected behavior, so they FAIL on the unfixed code.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpfsClient } from '../../features/storage/opfs-client';
import type { FileManifest } from '../../features/transfer/protocol-types';
import type { StoragePort } from '../../features/storage/storage-types';
import { SessionFileCache } from '../../features/transfer/session-file-cache';
import { cleanupTransfers, file, fixture, sessionId } from '../../../tests/unit/transfer-fixture';
import {
  controlMessages,
  controlTypes,
  disposeReconnected,
  startReconnectedReceiver
} from '../../../tests/unit/auto-resume-harness';

const BLOCK = 1048576;

const boundary = vi.hoisted(() => ({ storage: undefined as StoragePort | undefined }));

vi.mock('../../features/storage/capabilities', () => ({
  detectStorageCapabilities: vi.fn(async () => ({
    secureContext: true,
    opfs: true,
    syncAccessHandle: true,
    indexedDb: true,
    webLocks: true,
    quotaBytes: null,
    usageBytes: null,
    persistent: true
  })),
  requireStorageCapabilities: vi.fn()
}));

vi.mock('../test-boundary', async importOriginal => {
  const actual = await importOriginal<typeof import('../test-boundary')>();
  return {
    ...actual,
    createApplicationStorageClient: vi.fn(async () => {
      const storage = boundary.storage;
      if (!storage) throw new Error('test storage not configured');
      return { ...storage, dispose: () => {} } as unknown as OpfsClient;
    })
  };
});

afterEach(() => {
  disposeReconnected();
  cleanupTransfers();
  boundary.storage = undefined;
});

/**
 * Phase 1: interrupt a 4 MiB receive after exactly 2 committed blocks by closing the channel.
 * The fixture storage survives the interruption, like the IndexedDB journal survives a reload.
 */
async function interruptAfterTwoBlocks() {
  const f = fixture();
  const originalCreate = f.target.api.create;
  // Persist the remote actor the way the fixed storage will (design: create(manifest, { remoteActorId })).
  f.target.api.create = async (manifest: FileManifest, options?: { remoteActorId?: string }) => {
    const record = await originalCreate(manifest);
    if (options?.remoteActorId) Object.assign(record, { remoteActorId: options.remoteActorId });
    return record;
  };
  const originalCommit = f.target.api.commitBlock;
  f.target.api.commitBlock = (id, index, bytes, sha) => {
    if (index === 2) f.target.hold(new Promise<void>(() => {}));
    return originalCommit(id, index, bytes, sha);
  };

  void f.sender.offer(file(4 * BLOCK)).catch(() => {});
  await vi.waitFor(() => expect(f.target.record?.checkpoint.durableOffset).toBe(2 * BLOCK), {
    timeout: 5000
  });
  const transferId = f.target.record!.manifest.transferId;
  f.a.close();
  await vi.waitFor(() => expect(f.receiver.progress?.stage).toBe('paused'), { timeout: 2000 });
  f.target.hold(Promise.resolve());
  cleanupTransfers();
  return { f, transferId };
}

describe('auto-resume exploration: authority down at reconnect (1.1 / 2.1)', () => {
  it('sends one RESUME_OFFER at 2 MiB once signaling authority returns', async () => {
    const { f, transferId } = await interruptAfterTwoBlocks();

    // The previous runtime's teardown marks the interrupted receive (useTransferEngine cleanup).
    // The fixed design removes this marker API; durable storage becomes the source of truth.
    const cache = new SessionFileCache();
    const markInterrupted = Reflect.get(cache, 'setInterrupted') as
      ((sid: string, id: string) => void) | undefined;
    markInterrupted?.call(cache, sessionId, transferId);

    const { receiverChannel, runtime, signaling, resumeErrors, resumeAttempts } =
      await startReconnectedReceiver(f, cache, false, boundary);

    // Let the startup auto-resume run against the new channel while authority is still down.
    await runtime.engine!.waitForProtocol();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(controlMessages(receiverChannel, 'RESUME_OFFER')).toHaveLength(0);

    // Authority returns: deliver the same events useTransferEngine reacts to.
    signaling.setAuthority(true);
    runtime.adapter?.batch.handleAuthorityChange();

    await vi.waitFor(
      () => {
        const offers = controlMessages(receiverChannel, 'RESUME_OFFER');
        expect(
          offers,
          `RESUME_OFFER count after authority returned; resumeRecord attempts: ` +
            `[${resumeAttempts.join(', ')}]; resume errors: [${resumeErrors.join(', ')}]; ` +
            `receiver control types: [${controlTypes(receiverChannel).join(', ')}]`
        ).toHaveLength(1);
        expect(offers[0]!.durableOffset).toBe(2 * BLOCK);
      },
      { timeout: 3000, interval: 50 }
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(controlMessages(receiverChannel, 'RESUME_OFFER')).toHaveLength(1);
  });
});

describe('auto-resume exploration: reload or session cache reset (1.2 / 2.2)', () => {
  it('sends one RESUME_OFFER at 2 MiB from durable storage without user action', async () => {
    const { f, transferId } = await interruptAfterTwoBlocks();
    const stored = f.target.record!;
    // Durable state that survives the reload: same transfer, 2 MiB committed, same remote actor.
    expect(stored.checkpoint.durableOffset).toBe(2 * BLOCK);
    expect(['transferring', 'paused', 'recovering']).toContain(stored.stage);

    // Reload / cache reset: a fresh SessionFileCache with no interrupted marker and no files.
    const cache = new SessionFileCache();

    const { receiverChannel, runtime, resumeErrors, resumeAttempts } =
      await startReconnectedReceiver(f, cache, true, boundary);
    await runtime.engine!.waitForProtocol();

    await vi.waitFor(
      () => {
        const offers = controlMessages(receiverChannel, 'RESUME_OFFER');
        const record = f.target.record;
        expect(
          offers,
          `RESUME_OFFER count after reload; stored record: stage=${record?.stage}, ` +
            `durableOffset=${record?.checkpoint.durableOffset}, ` +
            `remoteActorId=${String(Reflect.get(record ?? {}, 'remoteActorId'))}; ` +
            `resumeRecord attempts: [${resumeAttempts.join(', ')}]; ` +
            `resume errors: [${resumeErrors.join(', ')}]; ` +
            `receiver control types: [${controlTypes(receiverChannel).join(', ')}]`
        ).toHaveLength(1);
        expect(offers[0]!.durableOffset).toBe(2 * BLOCK);
        // RESUME_OFFER (protocol v2) carries the transfer ID inside its manifest.
        expect(offers[0]!.manifest?.transferId).toBe(transferId);
      },
      { timeout: 3000, interval: 50 }
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(controlMessages(receiverChannel, 'RESUME_OFFER')).toHaveLength(1);
  });
});
