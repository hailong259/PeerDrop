/**
 * Reconnect harness for the auto-resume tests (bugfix spec `android-wifi-transfer-reliability`).
 *
 * After a fixture transfer is interrupted, `startReconnectedReceiver` opens a new DataChannel pair,
 * creates a remote sender controller on one end, and starts a receiver transfer runtime through
 * `initializeTransferRuntime` on the other, against the same durable fixture storage.
 *
 * The calling test file must mock `src/app/test-boundary` so `createApplicationStorageClient`
 * returns `boundary.storage`, and mock `src/features/storage/capabilities`. `vi.mock` only takes
 * effect in test files, so those mocks cannot live here.
 */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type {
  BatchOfferPermit,
  SessionView,
  TransferPermit
} from '../../src/features/pairing/session-types';
import type { SignalingClient } from '../../src/features/pairing/signalr-client';
import type { StoragePort, TransferRecord } from '../../src/features/storage/storage-types';
import type { FileManifest, TransferProgress } from '../../src/features/transfer/protocol-types';
import { UiProgressCoalescer } from '../../src/features/transfer/progress';
import type { SessionFileCache } from '../../src/features/transfer/session-file-cache';
import {
  createTransferController,
  type TransferController
} from '../../src/features/transfer/transfer-controller';
import {
  initializeTransferRuntime,
  type TransferEngineCallbacks,
  type TransferSessionMutableState
} from '../../src/app/hooks/transfer-engine-wiring';
import { Channel, actorA, actorB, type fixture, sessionId } from './transfer-fixture';

type Listener = (value: unknown) => void;

export interface FakeSignalingOptions {
  /**
   * Simulated round trip of `authorizeFileOffer`. When set, authority is checked again after the
   * delay, so a drop during the call rejects with `CONTROL_UNAVAILABLE` like a real hub invoke.
   */
  authorizeLatencyMs?: () => number;
}

/** Minimal signaling stand-in: toggleable authority plus the events the app listens to. */
export function fakeSignaling(
  onFilePermit: (permit: TransferPermit) => void,
  initialAuthority = false,
  options: FakeSignalingOptions = {}
) {
  let canSignal = initialAuthority;
  const listeners = new Map<string, Set<Listener>>();
  const client = {
    get canSignal() {
      return canSignal;
    },
    on(name: string, listener: Listener) {
      const set = listeners.get(name) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(name, set);
      return () => set.delete(listener);
    },
    authorizeFileOffer: async (sid: string, transferId: string): Promise<TransferPermit> => {
      if (!canSignal) throw new Error('CONTROL_UNAVAILABLE');
      const latency = options.authorizeLatencyMs?.();
      if (latency !== undefined) {
        await new Promise(resolve => setTimeout(resolve, latency));
        if (!canSignal) throw new Error('CONTROL_UNAVAILABLE');
      }
      const permit: TransferPermit = {
        permitId: randomUUID(),
        sessionId: sid,
        senderId: actorB,
        receiverId: actorA,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      onFilePermit(permit);
      return permit;
    },
    authorizeBatchOffer: async (): Promise<BatchOfferPermit> => {
      throw new Error('CONTROL_UNAVAILABLE');
    }
  };
  return {
    client: client as unknown as SignalingClient,
    setAuthority(value: boolean) {
      canSignal = value;
      for (const listener of listeners.get('ConnectionState') ?? [])
        listener({ state: value ? 'connected' : 'reconnecting' });
    }
  };
}

export function controlMessages(channel: Channel, type: string) {
  return channel.controls
    .map(
      raw =>
        JSON.parse(raw) as {
          type: string;
          durableOffset?: number;
          manifest?: { transferId?: string };
        }
    )
    .filter(message => message.type === type);
}

export function controlTypes(channel: Channel) {
  return [...new Set(channel.controls.map(raw => (JSON.parse(raw) as { type: string }).type))];
}

const disposers: (() => void)[] = [];

/** Disposes every runtime and remote controller created by `startReconnectedReceiver`. */
export function disposeReconnected() {
  disposers.splice(0).forEach(dispose => dispose());
}

export interface ReconnectOptions {
  /**
   * The remote sender's source file. When set, the remote answers `RESUME_OFFER` with
   * `resume(sourceFile, record)` and authorizes its `RESUME_ACCEPT`, so the transfer can finish.
   * When absent, the remote rejects resume offers (exploration tests only check the offer).
   */
  sourceFile?: File;
  /** The remote sender's manifest preparation, used for its full-file hash. */
  prepare?: (
    file: File,
    signal: AbortSignal,
    onProgress: (n: number) => void
  ) => Promise<FileManifest>;
  signaling?: FakeSignalingOptions;
  /** Called with the new channel pair before any controller uses it, e.g. to record frames. */
  onChannels?: (senderChannel: Channel, receiverChannel: Channel) => void;
}

/**
 * Phase 2 of an interruption test: a new DataChannel pair, a remote sender controller, and a new
 * receiver runtime started through `initializeTransferRuntime` with the given cache and signaling
 * authority. `boundary.storage` is set to the fixture's receiver storage.
 */
export async function startReconnectedReceiver(
  f: ReturnType<typeof fixture>,
  cache: SessionFileCache,
  initialAuthority: boolean,
  boundary: { storage: StoragePort | undefined },
  options: ReconnectOptions = {}
) {
  const senderChannel = new Channel(),
    receiverChannel = new Channel();
  senderChannel.peer = receiverChannel;
  receiverChannel.peer = senderChannel;
  options.onChannels?.(senderChannel, receiverChannel);

  const reconnectEpoch = randomUUID();
  let remote!: TransferController;
  const remoteErrors: string[] = [];
  const signaling = fakeSignaling(
    permit => remote.onPermit(permit),
    initialAuthority,
    options.signaling
  );
  const runtime: TransferSessionMutableState = {
    active: true,
    engine: undefined,
    adapter: undefined,
    client: undefined,
    textCtrl: undefined
  };
  const sourceFile = options.sourceFile;
  remote = createTransferController({
    channel: senderChannel as unknown as RTCDataChannel,
    epoch: reconnectEpoch,
    storage: f.source.api,
    authorization: { sessionId, localActorId: actorA, remoteActorId: actorB },
    prepare: options.prepare,
    authorizeOffer: async transferId => {
      if (!sourceFile) throw new Error('not used');
      const permit: TransferPermit = {
        permitId: randomUUID(),
        sessionId,
        senderId: actorA,
        receiverId: actorB,
        transferId,
        expiresAt: new Date(Date.now() + 10000).toISOString()
      };
      runtime.engine?.onPermit(permit);
      return permit;
    },
    onResumeOffer: sourceFile
      ? record => {
          void remote.resume(sourceFile, record).catch((error: unknown) => {
            remoteErrors.push(error instanceof Error ? error.message : String(error));
          });
        }
      : undefined,
    onOffer: () => {},
    onProgress: () => {}
  });
  disposers.push(() => remote.dispose());

  const session: SessionView = {
    sessionId,
    ownerId: actorA,
    guestId: actorB,
    state: 'paired'
  };
  boundary.storage = f.target.api;

  const resumeErrors: string[] = [];
  const callbacks: TransferEngineCallbacks = {
    onClearPendingFiles: () => {},
    onSetResumeRequest: () => {},
    onSetRemoteResumeFiles: () => {},
    onSetAutoResumedPercent: () => {},
    onSetResumeError: code => {
      if (code) resumeErrors.push(code);
    },
    onSetWrongFileName: () => {},
    onRemoveRemoteResume: () => {}
  };
  const ui = new UiProgressCoalescer((_value: TransferProgress) => {});
  const refs = {
    transferRef: { current: null },
    batchRef: { current: null },
    textController: { current: null },
    currentPair: { current: { session, actorId: actorB } },
    maxMessageBytesRef: { current: () => 262144 },
    rememberedBatchIdRef: { current: '' },
    currentRouteRef: { current: 'LAN' as const },
    callbacksRef: { current: callbacks }
  };
  disposers.push(() => {
    runtime.active = false;
    ui.stop();
    runtime.autoResume?.dispose();
    runtime.adapter?.dispose();
    runtime.client?.dispose();
  });

  await initializeTransferRuntime({
    transport: {
      channel: receiverChannel as unknown as RTCDataChannel,
      epoch: reconnectEpoch,
      session,
      actorId: actorB
    },
    signaling: signaling.client,
    cache,
    ui,
    permits: [],
    batchPermits: [],
    refs: refs as Parameters<typeof initializeTransferRuntime>[0]['refs'],
    setters: {
      setTransfer: () => {},
      setBatch: () => {},
      setBatchSnapshot: () => {},
      setProgress: () => {},
      setLastSaved: () => {},
      setStorageError: () => {},
      setLastReceivedText: () => {}
    },
    runtime
  });
  expect(runtime.engine).toBeDefined();

  // Diagnostic only: record how resume attempts settle so a failure names the cause.
  const resumeAttempts: string[] = [];
  const batch = runtime.adapter!.batch;
  const resumeRecord = batch.resumeRecord.bind(batch);
  batch.resumeRecord = async (record: TransferRecord, resumeOptions) => {
    try {
      const started = await resumeRecord(record, resumeOptions);
      resumeAttempts.push(`started=${started}`);
      return started;
    } catch (error) {
      resumeAttempts.push(`threw ${(error as Error).message}`);
      throw error;
    }
  };

  return {
    senderChannel,
    receiverChannel,
    remote,
    remoteErrors,
    runtime,
    signaling,
    resumeErrors,
    resumeAttempts
  };
}
