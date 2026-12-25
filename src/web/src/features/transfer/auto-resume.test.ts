import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransferRecord } from '../storage/storage-types';
import {
  AutoResumeCoordinator,
  selectAutoResumeCandidate,
  type AutoResumeCoordinatorOptions
} from './auto-resume';
import type { TransferStage } from './protocol-types';

const MiB = 1024 * 1024;

function record(
  transferId: string,
  overrides: {
    stage?: TransferStage;
    durableOffset?: number;
    size?: number;
    updatedAt?: number;
    remoteActorId?: string;
  } = {}
): TransferRecord {
  const size = overrides.size ?? 4 * MiB;
  const durableOffset = overrides.durableOffset ?? 2 * MiB;
  const rec: TransferRecord = {
    schemaVersion: 1,
    manifest: {
      protocolVersion: 2,
      transferId,
      size,
      integrityBlockSize: 1048576,
      name: `${transferId}.bin`,
      mimeType: 'application/octet-stream',
      lastModified: 1
    },
    checkpoint: { durableOffset, nextBlockIndex: Math.ceil(durableOffset / MiB) },
    stage: overrides.stage ?? 'paused',
    updatedAt: overrides.updatedAt ?? 100,
    locator: `${transferId}.part`
  };
  if (!('remoteActorId' in overrides)) rec.remoteActorId = 'peer-a';
  else if (overrides.remoteActorId !== undefined) rec.remoteActorId = overrides.remoteActorId;
  return rec;
}

describe('selectAutoResumeCandidate', () => {
  it('returns the newest eligible record from the same actor', () => {
    const records = [
      record('old', { updatedAt: 10 }),
      record('new', { updatedAt: 30, stage: 'transferring' }),
      record('mid', { updatedAt: 20, stage: 'recovering' })
    ];
    expect(selectAutoResumeCandidate(records, 'peer-a')?.manifest.transferId).toBe('new');
  });

  it('never matches records without, or with another, remote actor', () => {
    const records = [
      record('legacy', { remoteActorId: undefined, updatedAt: 50 }),
      record('other', { remoteActorId: 'peer-b', updatedAt: 40 })
    ];
    expect(selectAutoResumeCandidate(records, 'peer-a')).toBeNull();
    expect(selectAutoResumeCandidate([record('x', { remoteActorId: '' })], '')).toBeNull();
  });

  it('excludes finished, cancelled, and failed stages and complete offsets', () => {
    const excluded: TransferStage[] = [
      'cancelled',
      'failed',
      'verified',
      'saved',
      'export-pending'
    ];
    const records = [
      ...excluded.map((stage, i) => record(`s${i}`, { stage, updatedAt: 90 + i })),
      record('full', { durableOffset: 4 * MiB, size: 4 * MiB, updatedAt: 99 })
    ];
    expect(selectAutoResumeCandidate(records, 'peer-a')).toBeNull();
  });

  it('breaks updatedAt ties by the smallest transferId without mutating input', () => {
    const records = [record('b', { updatedAt: 5 }), record('a', { updatedAt: 5 })];
    const copy = structuredClone(records);
    expect(selectAutoResumeCandidate(records, 'peer-a')?.manifest.transferId).toBe('a');
    expect(records).toEqual(copy);
  });
});

interface Harness {
  options: AutoResumeCoordinatorOptions;
  emitAuthority: () => void;
  listenerCount: () => number;
  setAuthorized: (value: boolean) => void;
  resume: ReturnType<typeof vi.fn<(record: TransferRecord) => Promise<boolean>>>;
  fallback: ReturnType<typeof vi.fn<(records: TransferRecord[]) => void>>;
  onStarted: ReturnType<typeof vi.fn<(record: TransferRecord) => void>>;
  onGiveUp: ReturnType<typeof vi.fn<(code: string) => void>>;
}

function harness(
  records: TransferRecord[],
  resumeImpl: (record: TransferRecord) => Promise<boolean>,
  authorized = true
): Harness {
  let canAuthorize = authorized;
  const listeners = new Set<() => void>();
  const resume = vi.fn(resumeImpl);
  const fallback = vi.fn<(records: TransferRecord[]) => void>();
  const onStarted = vi.fn<(record: TransferRecord) => void>();
  const onGiveUp = vi.fn<(code: string) => void>();
  return {
    options: {
      list: () => Promise.resolve(records),
      remoteActorId: 'peer-a',
      resume,
      canAuthorize: () => canAuthorize,
      onAuthorityChange: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      waitForProtocol: () => Promise.resolve(),
      fallback,
      onStarted,
      onGiveUp
    },
    emitAuthority: () => listeners.forEach(listener => listener()),
    listenerCount: () => listeners.size,
    setAuthorized: value => {
      canAuthorize = value;
    },
    resume,
    fallback,
    onStarted,
    onGiveUp
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('AutoResumeCoordinator', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for authority, then resumes the candidate once', async () => {
    const candidate = record('t1');
    const h = harness([candidate], () => Promise.resolve(true), false);
    const coordinator = new AutoResumeCoordinator(h.options);
    const done = coordinator.start();
    await flush();
    expect(h.resume).not.toHaveBeenCalled();

    h.emitAuthority();
    await flush();
    expect(h.resume).not.toHaveBeenCalled();

    h.setAuthorized(true);
    h.emitAuthority();
    await done;
    expect(h.resume).toHaveBeenCalledTimes(1);
    expect(h.resume).toHaveBeenCalledWith(candidate);
    expect(h.onStarted).toHaveBeenCalledWith(candidate);
    expect(h.fallback).not.toHaveBeenCalled();
    expect(h.listenerCount()).toBe(0);
  });

  it('retries after CONTROL_UNAVAILABLE on the next authority change', async () => {
    const h = harness([record('t1')], () => Promise.resolve(true));
    h.resume.mockRejectedValueOnce(new Error('CONTROL_UNAVAILABLE'));
    const done = new AutoResumeCoordinator(h.options).start();
    await flush();
    expect(h.resume).toHaveBeenCalledTimes(1);

    await flush();
    expect(h.resume).toHaveBeenCalledTimes(1);

    h.emitAuthority();
    await done;
    expect(h.resume).toHaveBeenCalledTimes(2);
    expect(h.onStarted).toHaveBeenCalledTimes(1);
    expect(h.onGiveUp).not.toHaveBeenCalled();
  });

  it('stops at once on PARTIAL_NOT_FOUND', async () => {
    const h = harness([record('t1')], () => Promise.reject(new Error('PARTIAL_NOT_FOUND')));
    await new AutoResumeCoordinator(h.options).start();
    expect(h.resume).toHaveBeenCalledTimes(1);
    expect(h.onGiveUp).toHaveBeenCalledWith('PARTIAL_NOT_FOUND');
    expect(h.fallback).not.toHaveBeenCalled();
  });

  it('gives up after 3 failures and falls back', async () => {
    vi.useFakeTimers();
    const records = [record('t1')];
    const h = harness(records, () => Promise.reject(new Error('STORAGE_FAILED')));
    const done = new AutoResumeCoordinator(h.options).start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.resume).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.resume).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(h.resume).toHaveBeenCalledTimes(3);
    expect(h.onGiveUp).toHaveBeenCalledWith('STORAGE_FAILED');
    expect(h.fallback).toHaveBeenCalledWith(records);
  });

  it('counts a resume that did not start as a failure', async () => {
    vi.useFakeTimers();
    const h = harness([record('t1')], () => Promise.resolve(false));
    const done = new AutoResumeCoordinator(h.options).start();
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(h.resume).toHaveBeenCalledTimes(3);
    expect(h.onGiveUp).toHaveBeenCalledWith('RESUME_NOT_STARTED');
  });

  it('stops without retrying and calls fallback for DIRECTORY_PERMISSION_REQUIRED', async () => {
    const records = [record('t1')];
    const h = harness(records, () => Promise.reject(new Error('DIRECTORY_PERMISSION_REQUIRED')));
    await new AutoResumeCoordinator(h.options).start();
    expect(h.resume).toHaveBeenCalledTimes(1);
    expect(h.onGiveUp).toHaveBeenCalledWith('DIRECTORY_PERMISSION_REQUIRED');
    expect(h.fallback).toHaveBeenCalledTimes(1);
    expect(h.fallback).toHaveBeenCalledWith(records);
  });

  it('falls back without resuming when there is no candidate', async () => {
    const records = [record('other', { remoteActorId: 'peer-b' })];
    const h = harness(records, () => Promise.resolve(true));
    await new AutoResumeCoordinator(h.options).start();
    expect(h.resume).not.toHaveBeenCalled();
    expect(h.fallback).toHaveBeenCalledTimes(1);
    expect(h.fallback).toHaveBeenCalledWith(records);
  });

  it('stops everything after dispose', async () => {
    const h = harness([record('t1')], () => Promise.resolve(true), false);
    const coordinator = new AutoResumeCoordinator(h.options);
    const done = coordinator.start();
    await flush();
    expect(h.listenerCount()).toBe(1);

    coordinator.dispose();
    await done;
    h.setAuthorized(true);
    h.emitAuthority();
    await flush();
    expect(h.listenerCount()).toBe(0);
    expect(h.resume).not.toHaveBeenCalled();
    expect(h.onStarted).not.toHaveBeenCalled();
    expect(h.onGiveUp).not.toHaveBeenCalled();
    expect(h.fallback).not.toHaveBeenCalled();
  });

  it('fires no callbacks when disposed while a resume is in flight', async () => {
    let finish: (value: boolean) => void = () => undefined;
    const h = harness(
      [record('t1')],
      () =>
        new Promise<boolean>(resolve => {
          finish = resolve;
        })
    );
    const coordinator = new AutoResumeCoordinator(h.options);
    const done = coordinator.start();
    await flush();
    coordinator.dispose();
    finish(true);
    await done;
    expect(h.onStarted).not.toHaveBeenCalled();
  });

  it('never runs two resumes at once', async () => {
    let active = 0;
    let maxActive = 0;
    let fail = true;
    let release: () => void = () => undefined;
    const h = harness([record('t1')], async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>(resolve => {
        release = resolve;
      });
      active -= 1;
      if (fail) {
        fail = false;
        throw new Error('CONTROL_UNAVAILABLE');
      }
      return true;
    });
    const coordinator = new AutoResumeCoordinator(h.options);
    const done = coordinator.start();
    const second = coordinator.start();
    await flush();
    h.emitAuthority();
    h.emitAuthority();
    await flush();
    expect(h.resume).toHaveBeenCalledTimes(1);

    release();
    await flush();
    expect(h.resume).toHaveBeenCalledTimes(2);
    release();
    await Promise.all([done, second]);
    expect(maxActive).toBe(1);
    expect(h.onStarted).toHaveBeenCalledTimes(1);
  });
});
