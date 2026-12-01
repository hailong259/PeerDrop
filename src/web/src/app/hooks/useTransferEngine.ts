import { useCallback, useEffect, useRef, useState } from 'react';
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
import { UiProgressCoalescer } from '../../features/transfer/progress';
import type {
  ResumeAvailableEntry,
  TransferProgress
} from '../../features/transfer/protocol-types';
import { clampedResumePercent } from '../../features/transfer/resume-errors';
import { SessionFileCache } from '../../features/transfer/session-file-cache';
import { TextTransferController } from '../../features/transfer/text-controller';
import type { TransferController } from '../../features/transfer/transfer-controller';
import { isTransferActive } from '../../features/transfer/transfer-state';
import { createApplicationStorageClient, mapTransferErrorCode } from '../test-boundary';
import { filterUnfinishedRecords } from './useStorageHistory';
import type { ActiveTransport, PairState } from './usePeerConnection';

interface UseTransferEngineOptions {
  signaling: SignalingClient;
  pair: PairState | null;
  transport: ActiveTransport | null;
  cohortRef: { current: string };
  currentRouteRef: { current: ConnectionRouteType };
  maxMessageBytes: () => number;
  onClearPendingFiles: () => void;
  onSetResumeRequest: (record: TransferRecord | null) => void;
  onSetRemoteResumeFiles: (
    files: ResumeAvailableEntry[] | ((curr: ResumeAvailableEntry[]) => ResumeAvailableEntry[])
  ) => void;
  onSetAutoResumedPercent: (percent: number | null) => void;
  onSetResumeError: (code: string) => void;
  onSetWrongFileName: (name: string | undefined) => void;
  onRemoveRemoteResume: (transferId: string) => void;
}

export function useTransferEngine({
  signaling,
  pair,
  transport,
  cohortRef,
  currentRouteRef,
  maxMessageBytes,
  onClearPendingFiles,
  onSetResumeRequest,
  onSetRemoteResumeFiles,
  onSetAutoResumedPercent,
  onSetResumeError,
  onSetWrongFileName,
  onRemoveRemoteResume
}: UseTransferEngineOptions) {
  const transferRef = useRef<TransferController | null>(null);
  const batchRef = useRef<BatchController | null>(null);
  const textController = useRef<TextTransferController | null>(null);
  const sessionFileCache = useRef<SessionFileCache | null>(null);
  const prevSessionIdRef = useRef('');
  const rememberedBatchIdRef = useRef('');
  const currentPair = useRef(pair);
  const maxMessageBytesRef = useRef(maxMessageBytes);

  const getSessionCache = (): SessionFileCache => {
    sessionFileCache.current ??= new SessionFileCache();
    return sessionFileCache.current;
  };

  useEffect(() => {
    currentPair.current = pair;
  }, [pair]);

  useEffect(() => {
    maxMessageBytesRef.current = maxMessageBytes;
  }, [maxMessageBytes]);

  const [transfer, setTransfer] = useState<TransferController | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [batch, setBatch] = useState<BatchController | null>(null);
  const [batchSnapshot, setBatchSnapshot] = useState<BatchSnapshot | null>(null);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [storageError, setStorageError] = useState('');
  const [canOffer, setCanOffer] = useState(false);
  const [lastReceivedText, setLastReceivedText] = useState<string | null>(null);

  useEffect(() => {
    const sid = pair?.session.sessionId ?? '';
    const pairedNow = !!sid && pair?.session.state === 'paired';
    const cache = getSessionCache();
    if (!pairedNow) {
      cache.clearSession();
      rememberedBatchIdRef.current = '';
      prevSessionIdRef.current = '';
      return;
    }

    if (prevSessionIdRef.current && prevSessionIdRef.current !== sid) {
      cache.clearSession(prevSessionIdRef.current);
      rememberedBatchIdRef.current = '';
    }
    prevSessionIdRef.current = sid;
  }, [pair?.session.sessionId, pair?.session.state]);

  useEffect(() => {
    const update = () => {
      setCanOffer(signaling.canSignal);
      batchRef.current?.handleAuthorityChange();
    };
    const off = [
      signaling.on('ConnectionState', value => {
        update();
        if (value.state !== 'connected' && cohortRef.current) {
          transferRef.current?.handleControlEvent({
            type: 'unavailable',
            sessionId: cohortRef.current.split(':')[0] ?? ''
          });
        }
      }),
      signaling.on('ControlSessionExpired', value => {
        update();
        transferRef.current?.handleControlEvent({
          type: 'session-expired',
          sessionId: value.sessionId
        });
      }),
      signaling.on('CredentialInvalidated', () => {
        update();
        if (cohortRef.current) {
          transferRef.current?.handleControlEvent({
            type: 'credential-invalidated',
            sessionId: cohortRef.current.split(':')[0] ?? ''
          });
        }
      })
    ];
    update();
    return () => off.forEach(fn => fn());
  }, [signaling, cohortRef]);

  useEffect(() => {
    if (!transport) return;
    let active = true;
    let engine: TransferController | undefined;
    let adapter: ReturnType<typeof createBatchTransferSession> | undefined;
    let client: OpfsClient | undefined;
    let textCtrl: TextTransferController | undefined;

    const cache = getSessionCache();
    const permits: TransferPermit[] = [];
    const batchPermits: BatchOfferPermit[] = [];
    const sessionId = transport.session.sessionId;
    let lastReceiveState: {
      transferId: string;
      durableOffset: number;
      stage: TransferProgress['stage'];
    } | null = null;
    let batchTerminal = false;

    const ui = new UiProgressCoalescer(value => {
      if (active) {
        setProgress(value);
        if (!isTransferActive(value)) onSetResumeRequest(null);
      }
    });

    const off = signaling.on('FileOfferAuthorized', permit => {
      if (engine) engine.onPermit(permit);
      else if (permits.length < 2) permits.push(permit);
    });
    const offBatch = signaling.on('BatchOfferAuthorized', permit => {
      if (adapter) adapter.batch.onPermit(permit);
      else if (batchPermits.length < 2) batchPermits.push(permit);
    });

    void (async () => {
      try {
        const capabilities = await detectStorageCapabilities();
        requireStorageCapabilities(capabilities);
        if (!active) return;

        client = await createApplicationStorageClient();
        if (!active) {
          client.dispose();
          return;
        }

        const owner = transport.actorId === transport.session.ownerId;
        const canAuthorize = () =>
          signaling.canSignal &&
          currentPair.current?.session.sessionId === sessionId &&
          currentPair.current?.actorId === transport.actorId;

        textCtrl = new TextTransferController({
          epoch: transport.epoch,
          send: msg => engine!.sendText(msg),
          onTextReceived: text => {
            if (active) setLastReceivedText(text);
          }
        });
        textController.current = textCtrl;

        const { createBatchTransferSession } =
          await import('../../features/transfer/batch-transfer-session');
        if (!active) return;

        adapter = createBatchTransferSession({
          channel: transport.channel,
          epoch: transport.epoch,
          storage: client,
          maxMessageBytes: maxMessageBytesRef.current(),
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
            if (!active) return;
            if (snapshot.stage === 'authorizing' || snapshot.stage === 'awaiting-consent') {
              setProgress(null);
              setStorageError('');
              onSetResumeError('');
              onSetWrongFileName(undefined);
              onSetAutoResumedPercent(null);
              batchTerminal = false;
              if (snapshot.direction === 'send') lastReceiveState = null;
            }
            if (snapshot.direction === 'send' && snapshot.stage === 'authorizing') {
              onClearPendingFiles();
            }
            setBatchSnapshot(snapshot);
            if (
              snapshot.direction === 'send' &&
              snapshot.stage === 'transferring' &&
              rememberedBatchIdRef.current !== snapshot.batchId
            ) {
              const files = snapshot.entries
                .map(e => adapter?.batch.getFile(e.transferId))
                .filter((f): f is File => !!f);
              if (files.length === snapshot.entries.length) {
                cache.rememberFiles(sessionId, snapshot.entries, files);
                rememberedBatchIdRef.current = snapshot.batchId;
              }
            }
            if (snapshot.direction === 'receive') {
              if (adapter?.batch.currentDirectory) {
                cache.setReceiveDirectory(sessionId, adapter.batch.currentDirectory);
              }
              if (['done', 'cancelled', 'rejected'].includes(snapshot.stage)) {
                batchTerminal = true;
                lastReceiveState = null;
                cache.setInterrupted(sessionId, null);
              } else {
                batchTerminal = false;
                const cur = snapshot.entries[snapshot.currentIndex];
                if (
                  cur &&
                  (cur.progress?.durableOffset ?? 0) > 0 &&
                  !['verified', 'saving', 'saved'].includes(cur.stage)
                ) {
                  lastReceiveState = {
                    transferId: cur.transferId,
                    durableOffset: cur.progress!.durableOffset,
                    stage: cur.progress!.stage
                  };
                }
                if (
                  snapshot.stage === 'stopped' &&
                  cur &&
                  (cur.progress?.durableOffset ?? 0) > 0 &&
                  !['verified', 'saving', 'saved'].includes(cur.stage)
                ) {
                  cache.setInterrupted(sessionId, cur.transferId);
                }
              }
            }
          },
          onContinueInterrupted: async transferId => {
            if (!active || !client || !adapter) return;
            try {
              const rec = await client.recover(transferId);
              if (active) {
                const started = await adapter.batch.resumeRecord(rec, {
                  directory: cache.getReceiveDirectory(sessionId),
                  allowPicker: false
                });
                if (!started) throw new Error('DIRECTORY_PERMISSION_DENIED');
                if (active && adapter.batch.snapshot?.stage === 'transferring') {
                  onSetAutoResumedPercent(
                    clampedResumePercent(rec.checkpoint.durableOffset, rec.manifest.size)
                  );
                }
              }
            } catch (err) {
              if (active) {
                onSetAutoResumedPercent(null);
                onSetResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
              }
              throw err;
            }
          },
          onResumeAvailable: files => {
            if (active) onSetRemoteResumeFiles(files);
          },
          onResumeOffer: record => {
            if (!active) return;
            if (
              adapter?.batch.snapshot &&
              ['done', 'cancelled', 'rejected'].includes(adapter.batch.snapshot.stage)
            ) {
              setBatchSnapshot(null);
            }
            const cached = cache.getFile(sessionId, record.manifest.transferId);
            if (cached && engine) {
              onSetResumeError('');
              onSetWrongFileName(undefined);
              onSetAutoResumedPercent(
                clampedResumePercent(record.checkpoint.durableOffset, record.manifest.size)
              );
              void engine.resume(cached, record).catch(err => {
                if (!active) return;
                onSetAutoResumedPercent(null);
                const code = mapTransferErrorCode(err, 'RESUME_FAILED');
                if (code === 'SOURCE_MISMATCH') onSetWrongFileName(cached.name);
                onSetResumeError(code);
                onSetResumeRequest(record);
              });
            } else {
              onSetAutoResumedPercent(null);
              onSetResumeError('');
              onSetWrongFileName(undefined);
              onSetResumeRequest(record);
            }
          },
          onProgress: value => {
            if (!active) return;
            const batchDir = adapter?.batch.snapshot?.direction;
            const batchStage = adapter?.batch.snapshot?.stage;
            const dir = batchDir ?? adapter?.engine.currentFile?.direction;
            if (value.stage === 'saved' || value.stage === 'verified') {
              onRemoveRemoteResume(value.transferId);
            }
            if (dir === 'receive') {
              if (
                ['verified', 'saved', 'export-pending'].includes(value.stage) ||
                (value.stage === 'cancelled' && batchStage !== 'stopped')
              ) {
                lastReceiveState = null;
                cache.setInterrupted(sessionId, null);
              } else if (value.durableOffset > 0 && value.stage !== 'cancelled') {
                lastReceiveState = {
                  transferId: value.transferId,
                  durableOffset: value.durableOffset,
                  stage: value.stage
                };
              }
            }
            ui.publish(value);
          },
          getRoute: () => currentRouteRef.current,
          onTextMessage: msg => textCtrl!.handleMessage(msg),
          onProtocolUnavailable: () => {
            if (active) setStorageError('PROTOCOL_UNSUPPORTED');
          },
          onResumeSaveError: code => {
            if (active) onSetResumeError(code);
          },
          onResumeSaved: id => {
            if (!active) return;
            setLastSaved(id);
            onRemoveRemoteResume(id);
          }
        });

        engine = adapter.engine;
        batchRef.current = adapter.batch;
        setBatch(adapter.batch);
        batchPermits.forEach(permit => adapter!.batch.onPermit(permit));
        batchPermits.length = 0;
        permits.forEach(permit => engine!.onPermit(permit));
        permits.length = 0;
        transferRef.current = engine;
        setTransfer(engine);

        void (async () => {
          try {
            await engine!.waitForProtocol();
            if (!active || !client || !adapter) return;
            const interruptedId = cache.consumeInterrupted(sessionId);
            if (interruptedId && active && client && adapter) {
              try {
                const recovered = await client.recover(interruptedId);
                if (active) {
                  const cachedDir = cache.getReceiveDirectory(sessionId);
                  const started = await adapter.batch.resumeRecord(recovered, {
                    directory: cachedDir,
                    allowPicker: false
                  });
                  if (active && started) {
                    onSetAutoResumedPercent(
                      clampedResumePercent(
                        recovered.checkpoint.durableOffset,
                        recovered.manifest.size
                      )
                    );
                    return;
                  }
                }
              } catch {
                if (active) onSetAutoResumedPercent(null);
              }
            }
            if (!active) return;
            const rows = await client.list();
            if (!active) return;
            const unfinished = filterUnfinishedRecords(rows)
              .slice(0, 16)
              .map(r => ({
                transferId: r.manifest.transferId,
                name: r.manifest.name,
                size: r.manifest.size,
                durableOffset: r.checkpoint.durableOffset
              }));
            if (unfinished.length > 0) {
              engine!.sendResumeAvailable(unfinished);
            }
          } catch {
            // ignore auto-resume initialization errors
          }
        })();
      } catch (error) {
        if (active) {
          setStorageError(mapTransferErrorCode(error, 'STORAGE_UNSUPPORTED'));
        }
      }
    })();

    return () => {
      active = false;
      off();
      offBatch();
      ui.stop();
      if (
        !batchTerminal &&
        lastReceiveState &&
        lastReceiveState.durableOffset > 0 &&
        currentPair.current?.session.sessionId === sessionId &&
        currentPair.current?.session.state === 'paired'
      ) {
        cache.setInterrupted(sessionId, lastReceiveState.transferId);
      }
      adapter?.dispose();
      client?.dispose();
      rememberedBatchIdRef.current = '';
      if (textController.current === textCtrl) textController.current = null;
      if (transferRef.current === engine) transferRef.current = null;
      if (batchRef.current === adapter?.batch) batchRef.current = null;
      setTransfer(null);
      setBatch(null);
    };
  }, [
    transport,
    signaling,
    currentRouteRef,
    onClearPendingFiles,
    onRemoveRemoteResume,
    onSetAutoResumedPercent,
    onSetRemoteResumeFiles,
    onSetResumeError,
    onSetResumeRequest,
    onSetWrongFileName
  ]);

  const clearBeforePeerClose = useCallback((cancelActive: boolean) => {
    textController.current = null;
    if (cancelActive) {
      void transferRef.current?.cancel(true).catch(() => {});
    }
  }, []);

  const sendText = useCallback(async (text: string) => {
    if (!textController.current) throw new Error('NOT_READY');
    await textController.current.sendText(text);
  }, []);

  const resetEngineStates = useCallback((includeSessionWide: boolean, clearLastSaved = true) => {
    setBatchSnapshot(null);
    setProgress(null);
    if (clearLastSaved) {
      setLastSaved(null);
    }
    setStorageError('');
    if (includeSessionWide) {
      setLastReceivedText(null);
    }
  }, []);

  const resetOnTransport = useCallback(() => {
    setTransfer(null);
    setBatch(null);
    setBatchSnapshot(null);
    setProgress(null);
    setLastSaved(null);
    setStorageError('');
  }, []);

  return {
    transfer,
    progress,
    setProgress,
    batch,
    batchSnapshot,
    setBatchSnapshot,
    lastSaved,
    storageError,
    setStorageError,
    canOffer,
    lastReceivedText,
    clearBeforePeerClose,
    sendText,
    resetEngineStates,
    resetOnTransport
  };
}
