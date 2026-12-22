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

export interface ReceiveProgressState {
  transferId: string;
  durableOffset: number;
  stage: TransferProgress['stage'];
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
  lastReceiveState: ReceiveProgressState | null;
  batchTerminal: boolean;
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

const FINISHED_RECEIVE_STAGES = new Set(['verified', 'saving', 'saved']);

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
        remoteActorId: owner ? transport.session.guestId! : transport.session.ownerId,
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
          runtime.batchTerminal = false;
          if (snapshot.direction === 'send') runtime.lastReceiveState = null;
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
            cache.rememberFiles(sessionId, snapshot.entries, files);
            refs.rememberedBatchIdRef.current = snapshot.batchId;
          }
        }
        if (snapshot.direction === 'receive') {
          if (runtime.adapter?.batch.currentDirectory) {
            cache.setReceiveDirectory(sessionId, runtime.adapter.batch.currentDirectory);
          }
          if (['done', 'cancelled', 'rejected'].includes(snapshot.stage)) {
            runtime.batchTerminal = true;
            runtime.lastReceiveState = null;
            cache.setInterrupted(sessionId, null);
          } else {
            runtime.batchTerminal = false;
            const cur = snapshot.entries[snapshot.currentIndex];
            if (
              cur &&
              (cur.progress?.durableOffset ?? 0) > 0 &&
              !FINISHED_RECEIVE_STAGES.has(cur.stage)
            ) {
              runtime.lastReceiveState = {
                transferId: cur.transferId,
                durableOffset: cur.progress!.durableOffset,
                stage: cur.progress!.stage
              };
            }
            if (
              snapshot.stage === 'stopped' &&
              cur &&
              (cur.progress?.durableOffset ?? 0) > 0 &&
              !FINISHED_RECEIVE_STAGES.has(cur.stage)
            ) {
              cache.setInterrupted(sessionId, cur.transferId);
            }
          }
        }
      },
      onContinueInterrupted: async transferId => {
        if (!runtime.active || !runtime.client || !runtime.adapter) return;
        const cbs = refs.callbacksRef.current;
        try {
          const rec = await runtime.client.recover(transferId);
          if (runtime.active) {
            const started = await runtime.adapter.batch.resumeRecord(rec, {
              directory: cache.getReceiveDirectory(sessionId),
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
        const cached = cache.getFile(sessionId, record.manifest.transferId);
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
        const batchDir = runtime.adapter?.batch.snapshot?.direction;
        const batchStage = runtime.adapter?.batch.snapshot?.stage;
        const dir = batchDir ?? runtime.adapter?.engine.currentFile?.direction;
        if (value.stage === 'saved' || value.stage === 'verified') {
          refs.callbacksRef.current.onRemoveRemoteResume(value.transferId);
        }
        if (dir === 'receive') {
          if (
            ['verified', 'saved', 'export-pending'].includes(value.stage) ||
            (value.stage === 'cancelled' && batchStage !== 'stopped')
          ) {
            runtime.lastReceiveState = null;
            cache.setInterrupted(sessionId, null);
          } else if (value.durableOffset > 0 && value.stage !== 'cancelled') {
            runtime.lastReceiveState = {
              transferId: value.transferId,
              durableOffset: value.durableOffset,
              stage: value.stage
            };
          }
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

    void runStartupAutoResume(sessionId, cache, refs, runtime);
  } catch (error) {
    if (runtime.active) {
      setters.setStorageError(mapTransferErrorCode(error, 'STORAGE_UNSUPPORTED'));
    }
  }
}

async function runStartupAutoResume(
  sessionId: string,
  cache: SessionFileCache,
  refs: TransferRuntimeRefs,
  runtime: TransferSessionMutableState
): Promise<void> {
  try {
    await runtime.engine!.waitForProtocol();
    if (!runtime.active || !runtime.client || !runtime.adapter) return;
    const interruptedId = cache.consumeInterrupted(sessionId);
    if (interruptedId && runtime.active && runtime.client && runtime.adapter) {
      try {
        const recovered = await runtime.client.recover(interruptedId);
        if (runtime.active) {
          const cachedDir = cache.getReceiveDirectory(sessionId);
          const started = await runtime.adapter.batch.resumeRecord(recovered, {
            directory: cachedDir,
            allowPicker: false
          });
          if (runtime.active && started) {
            refs.callbacksRef.current.onSetAutoResumedPercent(
              clampedResumePercent(recovered.checkpoint.durableOffset, recovered.manifest.size)
            );
            return;
          }
        }
      } catch {
        if (runtime.active) refs.callbacksRef.current.onSetAutoResumedPercent(null);
      }
    }
    if (!runtime.active) return;
    const rows = await runtime.client.list();
    if (!runtime.active) return;
    const unfinished = filterUnfinishedRecords(rows)
      .slice(0, 16)
      .map(r => ({
        transferId: r.manifest.transferId,
        name: r.manifest.name,
        size: r.manifest.size,
        durableOffset: r.checkpoint.durableOffset
      }));
    if (unfinished.length > 0) {
      runtime.engine!.sendResumeAvailable(unfinished);
    }
  } catch {
    // ignore auto-resume initialization errors
  }
}
