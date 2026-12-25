import type { ConnectionRouteType } from '../../features/connection/route-inspection';
import type { BatchOfferPermit, TransferPermit } from '../../features/pairing/session-types';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import {
  detectStorageCapabilities,
  requireStorageCapabilities
} from '../../features/storage/capabilities';
import {
  canChooseReceiveDirectory,
  chooseReceiveDirectory
} from '../../features/storage/directory-destination';
import type { OpfsClient } from '../../features/storage/opfs-client';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { BatchController } from '../../features/transfer/batch-controller';
import type { createBatchTransferSession } from '../../features/transfer/batch-transfer-session';
import type { BatchSnapshot } from '../../features/transfer/batch-types';
import type { UiProgressCoalescer } from '../../features/transfer/progress';
import type {
  ResumeAvailableEntry,
  TransferProgress
} from '../../features/transfer/protocol-types';
import { clampedResumePercent } from '../../features/transfer/resume-errors';
import type { SessionFileCache } from '../../features/transfer/session-file-cache';
import { TextTransferController } from '../../features/transfer/text-controller';
import type { TransferController } from '../../features/transfer/transfer-controller';
import { createApplicationStorageClient, mapTransferErrorCode } from '../test-boundary';
import { filterUnfinishedRecords } from './useStorageHistory';
import type { ActiveTransport, PairState } from './usePeerConnection';

export interface TransferEngineCallbacks {
  onClearPendingFiles: () => void;
  onSetResumeRequest: (record: TransferRecord | null) => void;
  onSetRemoteResumeFiles: (
    files: ResumeAvailableEntry[] | ((curr: ResumeAvailableEntry[]) => ResumeAvailableEntry[])
  ) => void;
  onSetAutoResumedPercent: (percent: number | null) => void;
  onSetResumeError: (code: string) => void;
  onSetWrongFileName: (name: string | undefined) => void;
  onRemoveRemoteResume: (transferId: string) => void;
  onKeepaliveTimeout?: () => void;
}

export interface TransferRuntimeRefs {
  transferRef: { current: TransferController | null };
  batchRef: { current: BatchController | null };
  textController: { current: TextTransferController | null };
  currentPair: { current: PairState | null };
  maxMessageBytesRef: { current: () => number };
  rememberedBatchIdRef: { current: string };
  currentRouteRef: { current: ConnectionRouteType };
  callbacksRef: { current: TransferEngineCallbacks };
}

export interface TransferRuntimeStateSetters {
  setTransfer: (value: TransferController | null) => void;
  setBatch: (value: BatchController | null) => void;
  setBatchSnapshot: (value: BatchSnapshot | null) => void;
  setProgress: (value: TransferProgress | null) => void;
  setLastSaved: (value: string | null) => void;
  setStorageError: (value: string) => void;
  setLastReceivedText: (value: string | null) => void;
}

export interface TransferSessionMutableState {
  active: boolean;
  engine: TransferController | undefined;
  adapter: ReturnType<typeof createBatchTransferSession> | undefined;
  client: OpfsClient | undefined;
  textCtrl: TextTransferController | undefined;
  /** Startup auto-resume for this runtime. Disposed with the runtime. */
  autoResume?: { dispose(): void };
}

export interface InitializeTransferArgs {
  transport: ActiveTransport;
  signaling: SignalingClient;
  cache: SessionFileCache;
  ui: UiProgressCoalescer;
  permits: TransferPermit[];
  batchPermits: BatchOfferPermit[];
  refs: TransferRuntimeRefs;
  setters: TransferRuntimeStateSetters;
  runtime: TransferSessionMutableState;
}

/**
 * Pure wiring helper that initializes storage, text controller, batch transfer session,
 * and auto-resume for a connected WebRTC DataChannel transport.
 */
export async function initializeTransferRuntime({
  transport,
  signaling,
  cache,
  ui,
  permits,
  batchPermits,
  refs,
  setters,
  runtime
}: InitializeTransferArgs): Promise<void> {
  const sessionId = transport.session.sessionId;
  const owner = transport.actorId === transport.session.ownerId;
  const remoteActorId = remoteActorOf(transport);

  try {
    const capabilities = await detectStorageCapabilities();
    requireStorageCapabilities(capabilities);
    if (!runtime.active) return;

    const client = await createApplicationStorageClient();
    runtime.client = client;
    if (!runtime.active) {
      client.dispose();
      return;
    }

    const canAuthorize = () =>
      signaling.canSignal &&
      refs.currentPair.current?.session.sessionId === sessionId &&
      refs.currentPair.current?.actorId === transport.actorId;

    const { waitForLowWater } = await import('../../features/transfer/send');
    if (!runtime.active) return;

    const textAbort = new AbortController();
    const onTextChannelClose = () => textAbort.abort(new Error('CHANNEL_CLOSED'));
    transport.channel.addEventListener?.('close', onTextChannelClose, { once: true });

    const textCtrl = new TextTransferController({
      epoch: transport.epoch,
      send: msg => runtime.engine!.sendText(msg),
      waitForCapacity:
        typeof transport.channel.addEventListener === 'function'
          ? () => waitForLowWater(transport.channel, textAbort.signal)
          : undefined,
      onTextReceived: text => {
        if (runtime.active) setters.setLastReceivedText(text);
      }
    });
    runtime.textCtrl = textCtrl;
    refs.textController.current = textCtrl;

    const { createBatchTransferSession } =
      await import('../../features/transfer/batch-transfer-session');
    if (!runtime.active) return;

    const adapter = createBatchTransferSession({
      channel: transport.channel,
      epoch: transport.epoch,
      storage: client,
      maxMessageBytes: refs.maxMessageBytesRef.current(),
      identity: {
        sessionId,
        localActorId: transport.actorId,
        remoteActorId,
        role: owner ? 'owner' : 'guest'
      },
      canAuthorize,
      authorizeFile: id => signaling.authorizeFileOffer(sessionId, id),
      authorizeBatch: id => signaling.authorizeBatchOffer(sessionId, id),
      canChooseDirectory: canChooseReceiveDirectory,
      chooseDirectory: chooseReceiveDirectory,
      onBatchState: snapshot => {
        if (!runtime.active) return;
        const cbs = refs.callbacksRef.current;

        if (snapshot.stage === 'authorizing' || snapshot.stage === 'awaiting-consent') {
          setters.setProgress(null);
          setters.setStorageError('');
          cbs.onSetResumeError('');
          cbs.onSetWrongFileName(undefined);
          cbs.onSetAutoResumedPercent(null);
        }
        if (snapshot.direction === 'send' && snapshot.stage === 'authorizing') {
          cbs.onClearPendingFiles();
        }
        setters.setBatchSnapshot(snapshot);
        if (
          snapshot.direction === 'send' &&
          snapshot.stage === 'transferring' &&
          refs.rememberedBatchIdRef.current !== snapshot.batchId
        ) {
          const files = snapshot.entries
            .map(e => runtime.adapter?.batch.getFile(e.transferId))
            .filter((f): f is File => !!f);
          if (files.length === snapshot.entries.length) {
            cache.rememberFiles(remoteActorId, snapshot.entries, files);
            refs.rememberedBatchIdRef.current = snapshot.batchId;
          }
        }
        if (snapshot.direction === 'receive' && runtime.adapter?.batch.currentDirectory) {
          cache.setReceiveDirectory(remoteActorId, runtime.adapter.batch.currentDirectory);
        }
      },
      onContinueInterrupted: async transferId => {
        if (!runtime.active || !runtime.client || !runtime.adapter) return;
        const cbs = refs.callbacksRef.current;
        try {
          const rec = await runtime.client.recover(transferId);
          if (runtime.active) {
            const started = await runtime.adapter.batch.resumeRecord(rec, {
              directory: cache.getReceiveDirectory(remoteActorId),
              allowPicker: false
            });
            if (!started) throw new Error('DIRECTORY_PERMISSION_DENIED');
            if (runtime.active && runtime.adapter.batch.snapshot?.stage === 'transferring') {
              cbs.onSetAutoResumedPercent(
                clampedResumePercent(rec.checkpoint.durableOffset, rec.manifest.size)
              );
            }
          }
        } catch (err) {
          if (runtime.active) {
            cbs.onSetAutoResumedPercent(null);
            cbs.onSetResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
          }
          throw err;
        }
      },
      onResumeAvailable: files => {
        if (runtime.active) refs.callbacksRef.current.onSetRemoteResumeFiles(files);
      },
      onResumeOffer: record => {
        if (!runtime.active) return;
        const cbs = refs.callbacksRef.current;
        if (
          runtime.adapter?.batch.snapshot &&
          ['done', 'cancelled', 'rejected'].includes(runtime.adapter.batch.snapshot.stage)
        ) {
          setters.setBatchSnapshot(null);
        }
        const cached = cache.getFile(remoteActorId, record.manifest.transferId);
        if (cached && runtime.engine) {
          cbs.onSetResumeError('');
          cbs.onSetWrongFileName(undefined);
          cbs.onSetAutoResumedPercent(
            clampedResumePercent(record.checkpoint.durableOffset, record.manifest.size)
          );
          void runtime.engine.resume(cached, record).catch(err => {
            if (!runtime.active) return;
            const latestCbs = refs.callbacksRef.current;
            latestCbs.onSetAutoResumedPercent(null);
            const code = mapTransferErrorCode(err, 'RESUME_FAILED');
            if (code === 'SOURCE_MISMATCH') latestCbs.onSetWrongFileName(cached.name);
            latestCbs.onSetResumeError(code);
            latestCbs.onSetResumeRequest(record);
          });
        } else {
          cbs.onSetAutoResumedPercent(null);
          cbs.onSetResumeError('');
          cbs.onSetWrongFileName(undefined);
          cbs.onSetResumeRequest(record);
        }
      },
      onProgress: value => {
        if (!runtime.active) return;
        if (value.stage === 'saved' || value.stage === 'verified') {
          refs.callbacksRef.current.onRemoveRemoteResume(value.transferId);
        }
        ui.publish(value);
      },
      getRoute: () => refs.currentRouteRef.current,
      onKeepaliveTimeout: () => refs.callbacksRef.current.onKeepaliveTimeout?.(),
      onTextMessage: msg => textCtrl.handleMessage(msg),
      onProtocolUnavailable: () => {
        if (runtime.active) setters.setStorageError('PROTOCOL_UNSUPPORTED');
      },
      onResumeSaveError: code => {
        if (runtime.active) refs.callbacksRef.current.onSetResumeError(code);
      },
      onResumeSaved: id => {
        if (!runtime.active) return;
        setters.setLastSaved(id);
        refs.callbacksRef.current.onRemoveRemoteResume(id);
      }
    });

    runtime.adapter = adapter;
    const engine = adapter.engine;
    runtime.engine = engine;
    refs.batchRef.current = adapter.batch;
    setters.setBatch(adapter.batch);
    batchPermits.forEach(permit => adapter.batch.onPermit(permit));
    batchPermits.length = 0;
    permits.forEach(permit => engine.onPermit(permit));
    permits.length = 0;
    refs.transferRef.current = engine;
    setters.setTransfer(engine);

    void runStartupAutoResume({ signaling, cache, refs, runtime, remoteActorId, canAuthorize });
  } catch (error) {
    if (runtime.active) {
      setters.setStorageError(mapTransferErrorCode(error, 'STORAGE_UNSUPPORTED'));
    }
  }
}

/** The peer on the other end of `transport`: the guest for the owner, the owner for the guest. */
export function remoteActorOf(transport: ActiveTransport): string {
  const { session, actorId } = transport;
  return actorId === session.ownerId ? (session.guestId ?? '') : session.ownerId;
}

/** Signaling events that change authority. `useTransferEngine` calls `batch.handleAuthorityChange()` on the same set. */
const AUTHORITY_EVENTS = [
  'ConnectionState',
  'ControlSessionExpired',
  'CredentialInvalidated'
] as const;

/**
 * Give-up codes that are not shown to the user: the record simply stays available for a manual
 * "Continue" (no writable directory without a picker, another transfer running, authority lost).
 */
const SILENT_GIVE_UP_CODES: ReadonlySet<string> = new Set([
  'RESUME_NOT_STARTED',
  'DIRECTORY_PERMISSION_REQUIRED',
  'TRANSFER_BUSY',
  'BATCH_BUSY',
  'CONTROL_UNAVAILABLE'
]);

interface StartupAutoResumeArgs {
  signaling: SignalingClient;
  cache: SessionFileCache;
  refs: TransferRuntimeRefs;
  runtime: TransferSessionMutableState;
  remoteActorId: string;
  canAuthorize: () => boolean;
}

/**
 * Resumes the newest durable partial received from `remoteActorId`, retrying while signaling
 * authority is unavailable. Falls back to announcing unfinished records with `RESUME_AVAILABLE`.
 */
async function runStartupAutoResume({
  signaling,
  cache,
  refs,
  runtime,
  remoteActorId,
  canAuthorize
}: StartupAutoResumeArgs): Promise<void> {
  try {
    // Loaded lazily so the coordinator stays out of the main entry bundle.
    const { AutoResumeCoordinator, isAutoResumeCandidate } =
      await import('../../features/transfer/auto-resume');
    const engine = runtime.engine;
    const client = runtime.client;
    const adapter = runtime.adapter;
    if (!runtime.active || !engine || !client || !adapter) return;

    let resumed: TransferRecord | null = null;
    const coordinator: InstanceType<typeof AutoResumeCoordinator> = new AutoResumeCoordinator({
      list: () => client.list(),
      remoteActorId,
      resume: async record => {
        if (!runtime.active) return false;
        const id = record.manifest.transferId;
        // A manual resume or a delete may have finished or removed the record since it was
        // listed. Stop quietly instead of reopening it or announcing it again.
        const latest = await client.get(id);
        if (!latest || !isAutoResumeCandidate(latest, remoteActorId)) {
          coordinator.dispose();
          return false;
        }
        const cachedDirectory = cache.getReceiveDirectory(remoteActorId);
        // Check directory writability before `client.recover(id)` so we never acquire the OPFS
        // Web Lock when desktop reload requires a user gesture to pick a folder.
        if (!(await adapter.batch.canResumeWithoutPicker(id, cachedDirectory))) {
          throw new Error('DIRECTORY_PERMISSION_REQUIRED');
        }
        if (!runtime.active) return false;
        let started = false;
        let code = '';
        try {
          const recovered = await client.recover(id);
          if (!runtime.active) return false;
          started = await adapter.batch.resumeRecord(recovered, {
            directory: cachedDirectory,
            allowPicker: false
          });
          if (started) resumed = recovered;
          return started;
        } catch (error) {
          // The coordinator reads the code from `message`, so map DOM errors such as NotAllowedError.
          code = mapTransferErrorCode(error, 'RESUME_FAILED');
          throw new Error(code);
        } finally {
          // `recover` opened the partial and holds its Web Lock. Release it when nothing resumed,
          // unless another transfer or resume is running and may be using it.
          if (!started && runtime.active && code !== 'BATCH_BUSY' && !engine.busy())
            await client.close(id).catch(() => {});
        }
      },
      canAuthorize,
      onAuthorityChange: listener => {
        const off = AUTHORITY_EVENTS.map(name => signaling.on(name, () => listener()));
        return () => off.forEach(fn => fn());
      },
      // `currentFile` stays set after a transfer ends, so ask the engine whether one is running.
      isBusy: () => engine.busy(),
      waitForProtocol: () => engine.waitForProtocol(),
      fallback: records => {
        if (!runtime.active) return;
        const unfinished = filterUnfinishedRecords(records)
          .slice(0, 16)
          .map(r => ({
            transferId: r.manifest.transferId,
            name: r.manifest.name,
            size: r.manifest.size,
            durableOffset: r.checkpoint.durableOffset
          }));
        if (unfinished.length > 0) engine.sendResumeAvailable(unfinished);
      },
      onStarted: record => {
        if (!runtime.active) return;
        const started = resumed ?? record;
        refs.callbacksRef.current.onSetAutoResumedPercent(
          clampedResumePercent(started.checkpoint.durableOffset, started.manifest.size)
        );
      },
      onGiveUp: code => {
        if (!runtime.active) return;
        const cbs = refs.callbacksRef.current;
        cbs.onSetAutoResumedPercent(null);
        if (!SILENT_GIVE_UP_CODES.has(code)) cbs.onSetResumeError(code);
      }
    });
    runtime.autoResume = coordinator;
    await coordinator.start();
  } catch {
    // Startup auto-resume is best effort.
  }
}
