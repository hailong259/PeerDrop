import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionState } from '../../features/connection/connection-types';
import type { ConnectionRouteType } from '../../features/connection/route-inspection';
import { WakeLockManager } from '../../features/device/wake-lock';
import type { BatchOfferPermit, TransferPermit } from '../../features/pairing/session-types';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import { batchKvStore } from '../../features/storage/batch-kv';
import {
  detectStorageCapabilities,
  requireStorageCapabilities
} from '../../features/storage/capabilities';
import {
  canChooseReceiveDirectory,
  chooseReceiveDirectory
} from '../../features/storage/directory-destination';
import { OpfsClient } from '../../features/storage/opfs-client';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { BatchController } from '../../features/transfer/batch-controller';
import { createBatchTransferSession } from '../../features/transfer/batch-transfer-session';
import {
  BATCH_MAX_FILES,
  type BatchItem,
  type BatchSnapshot
} from '../../features/transfer/batch-types';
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
import type { TransferWorkspaceProps } from '../../features/transfer/TransferWorkspace';
import { useI18n } from '../../i18n/I18nContext';
import { createApplicationStorageClient, mapTransferErrorCode } from '../test-boundary';
import type { ActiveTransport, PairState } from './usePeerConnection';

interface UseTransferSessionOptions {
  signaling: SignalingClient;
  pair: PairState | null;
  transport: ActiveTransport | null;
  hadTransport: boolean;
  connectionState: ConnectionState;
  cohortRef: { current: string };
  currentRouteRef: { current: ConnectionRouteType };
  maxMessageBytes: () => number;
}

export function useTransferSession({
  signaling,
  pair,
  transport,
  hadTransport,
  connectionState,
  cohortRef,
  currentRouteRef,
  maxMessageBytes
}: UseTransferSessionOptions) {
  const { t, format } = useI18n();

  const transferRef = useRef<TransferController | null>(null);
  const batchRef = useRef<BatchController | null>(null);
  const textController = useRef<TextTransferController | null>(null);
  const sessionFileCache = useRef(new SessionFileCache());
  const prevSessionIdRef = useRef('');
  const rememberedBatchIdRef = useRef('');
  const wakeLock = useRef(new WakeLockManager());
  const currentPair = useRef(pair);
  const maxMessageBytesRef = useRef(maxMessageBytes);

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
  const [resumeRequest, setResumeRequest] = useState<TransferRecord | null>(null);
  const [historyStorage, setHistoryStorage] = useState<OpfsClient | null>(null);
  const [storageError, setStorageError] = useState('');
  const [canOffer, setCanOffer] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [unfinishedRecords, setUnfinishedRecords] = useState<TransferRecord[]>([]);
  const [remoteResumeFiles, setRemoteResumeFiles] = useState<ResumeAvailableEntry[]>([]);
  const [autoResumedPercent, setAutoResumedPercent] = useState<number | null>(null);
  const [resumeError, setResumeError] = useState('');
  const [wrongFileName, setWrongFileName] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<{
    file: Blob | File;
    name: string;
    mimeType: string;
  } | null>(null);
  const [lastReceivedText, setLastReceivedText] = useState<string | null>(null);

  const pairSessionId = pair?.session.sessionId ?? '';
  const pairIsPaired = !!pairSessionId && pair?.session.state === 'paired';
  const [prevPairState, setPrevPairState] = useState<{ sid: string; isPaired: boolean }>({
    sid: pairSessionId,
    isPaired: pairIsPaired
  });
  const [prevTransport, setPrevTransport] = useState<ActiveTransport | null>(transport);

  const resetAllSessionState = () => {
    setPendingFiles([]);
    setRemoteResumeFiles([]);
    setAutoResumedPercent(null);
    setBatchSnapshot(null);
    setProgress(null);
    setLastSaved(null);
    setResumeRequest(null);
    setResumeError('');
    setWrongFileName(undefined);
    setLastReceivedText(null);
    setStorageError('');
    setPreview(null);
  };

  if (prevPairState.sid !== pairSessionId || prevPairState.isPaired !== pairIsPaired) {
    const prevSid = prevPairState.sid;
    const wasPaired = prevPairState.isPaired;
    setPrevPairState({ sid: pairSessionId, isPaired: pairIsPaired });
    if (!pairIsPaired) {
      setPendingFiles([]);
      setRemoteResumeFiles([]);
      setAutoResumedPercent(null);
      if (wasPaired && prevSid) {
        resetAllSessionState();
      }
    } else if (wasPaired && prevSid && prevSid !== pairSessionId) {
      resetAllSessionState();
    }
  }

  if (prevTransport !== transport) {
    setPrevTransport(transport);
    if (transport) {
      setTransfer(null);
      setBatch(null);
      setBatchSnapshot(null);
      setProgress(null);
      setLastSaved(null);
      setResumeRequest(null);
      setRemoteResumeFiles([]);
      setAutoResumedPercent(null);
      setStorageError('');
      setResumeError('');
      setWrongFileName(undefined);
    }
  }

  useEffect(() => () => wakeLock.current.dispose(), []);

  const refreshUnfinished = useCallback(async (client: OpfsClient) => {
    try {
      const rows = await client.list();
      setUnfinishedRecords(
        rows.filter(r => !['verified', 'saved', 'export-pending'].includes(r.stage))
      );
    } catch {
      // ignore storage list errors during teardown
    }
  }, []);

  useEffect(() => {
    if (!historyStorage) return;
    let active = true;
    void (async () => {
      try {
        const rows = await historyStorage.list();
        if (!active) return;
        setUnfinishedRecords(
          rows.filter(r => !['verified', 'saved', 'export-pending'].includes(r.stage))
        );
      } catch {
        // ignore storage list errors during teardown
      }
    })();
    return () => {
      active = false;
    };
  }, [historyStorage, pair?.session.sessionId, progress?.stage, batchSnapshot?.stage, lastSaved]);

  useEffect(() => {
    const sid = pair?.session.sessionId ?? '';
    const pairedNow = !!sid && pair?.session.state === 'paired';
    if (!pairedNow) {
      sessionFileCache.current.clearSession();
      rememberedBatchIdRef.current = '';
      prevSessionIdRef.current = '';
      return;
    }

    if (prevSessionIdRef.current && prevSessionIdRef.current !== sid) {
      sessionFileCache.current.clearSession(prevSessionIdRef.current);
      rememberedBatchIdRef.current = '';
    }
    prevSessionIdRef.current = sid;
  }, [pair?.session.sessionId, pair?.session.state]);

  useEffect(() => {
    let active = true;
    let client: OpfsClient | undefined;
    void batchKvStore.listActiveSessions().catch(() => {});
    void detectStorageCapabilities()
      .then(capabilities => {
        requireStorageCapabilities(capabilities);
        if (!active) return;
        client = new OpfsClient();
        setHistoryStorage(client);
      })
      .catch(() => {});
    return () => {
      active = false;
      client?.dispose();
    };
  }, []);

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
            sessionId: cohortRef.current.split(':')[0]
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
            sessionId: cohortRef.current.split(':')[0]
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
        if (!isTransferActive(value)) setResumeRequest(null);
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
              setResumeError('');
              setWrongFileName(undefined);
              setAutoResumedPercent(null);
              batchTerminal = false;
              if (snapshot.direction === 'send') lastReceiveState = null;
            }
            if (snapshot.direction === 'send' && snapshot.stage === 'authorizing') {
              setPendingFiles([]);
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
                sessionFileCache.current.rememberFiles(sessionId, snapshot.entries, files);
                rememberedBatchIdRef.current = snapshot.batchId;
              }
            }
            if (snapshot.direction === 'receive') {
              if (adapter?.batch.currentDirectory) {
                sessionFileCache.current.setReceiveDirectory(
                  sessionId,
                  adapter.batch.currentDirectory
                );
              }
              if (['done', 'cancelled', 'rejected'].includes(snapshot.stage)) {
                batchTerminal = true;
                lastReceiveState = null;
                sessionFileCache.current.setInterrupted(sessionId, null);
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
                  sessionFileCache.current.setInterrupted(sessionId, cur.transferId);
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
                  directory: sessionFileCache.current.getReceiveDirectory(sessionId),
                  allowPicker: false
                });
                if (!started) throw new Error('DIRECTORY_PERMISSION_DENIED');
                if (active && adapter.batch.snapshot?.stage === 'transferring') {
                  setAutoResumedPercent(
                    clampedResumePercent(rec.checkpoint.durableOffset, rec.manifest.size)
                  );
                }
              }
            } catch (err) {
              if (active) {
                setAutoResumedPercent(null);
                setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
              }
              throw err;
            }
          },
          onResumeAvailable: files => {
            if (active) setRemoteResumeFiles(files);
          },
          onResumeOffer: record => {
            if (!active) return;
            if (
              adapter?.batch.snapshot &&
              ['done', 'cancelled', 'rejected'].includes(adapter.batch.snapshot.stage)
            ) {
              setBatchSnapshot(null);
            }
            const cached = sessionFileCache.current.getFile(sessionId, record.manifest.transferId);
            if (cached && engine) {
              setResumeError('');
              setWrongFileName(undefined);
              setAutoResumedPercent(
                clampedResumePercent(record.checkpoint.durableOffset, record.manifest.size)
              );
              void engine.resume(cached, record).catch(err => {
                if (!active) return;
                setAutoResumedPercent(null);
                const code = mapTransferErrorCode(err, 'RESUME_FAILED');
                if (code === 'SOURCE_MISMATCH') setWrongFileName(cached.name);
                setResumeError(code);
                setResumeRequest(record);
              });
            } else {
              setAutoResumedPercent(null);
              setResumeError('');
              setWrongFileName(undefined);
              setResumeRequest(record);
            }
          },
          onProgress: value => {
            if (!active) return;
            const batchDir = adapter?.batch.snapshot?.direction;
            const batchStage = adapter?.batch.snapshot?.stage;
            const dir = batchDir ?? adapter?.engine.currentFile?.direction;
            if (value.stage === 'saved' || value.stage === 'verified') {
              setRemoteResumeFiles(curr =>
                curr.some(f => f.transferId === value.transferId)
                  ? curr.filter(f => f.transferId !== value.transferId)
                  : curr
              );
            }
            if (dir === 'receive') {
              if (
                ['verified', 'saved', 'export-pending'].includes(value.stage) ||
                (value.stage === 'cancelled' && batchStage !== 'stopped')
              ) {
                lastReceiveState = null;
                sessionFileCache.current.setInterrupted(sessionId, null);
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
            if (active) setResumeError(code);
          },
          onResumeSaved: id => {
            if (!active) return;
            setLastSaved(id);
            setRemoteResumeFiles(curr =>
              curr.some(f => f.transferId === id) ? curr.filter(f => f.transferId !== id) : curr
            );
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

        // Tier-1 receiver auto-resume or Tier-2 RESUME_AVAILABLE broadcast once protocol is ready
        void (async () => {
          try {
            await engine!.waitForProtocol();
            if (!active || !client || !adapter) return;
            const interruptedId = sessionFileCache.current.consumeInterrupted(sessionId);
            if (interruptedId && active && client && adapter) {
              try {
                const recovered = await client.recover(interruptedId);
                if (active) {
                  const cachedDir = sessionFileCache.current.getReceiveDirectory(sessionId);
                  const started = await adapter.batch.resumeRecord(recovered, {
                    directory: cachedDir,
                    allowPicker: false
                  });
                  if (active && started) {
                    setAutoResumedPercent(
                      clampedResumePercent(
                        recovered.checkpoint.durableOffset,
                        recovered.manifest.size
                      )
                    );
                    return;
                  }
                }
              } catch {
                if (active) setAutoResumedPercent(null);
              }
            }
            if (!active) return;
            const rows = await client.list();
            if (!active) return;
            const unfinished = rows
              .filter(r => !['verified', 'saved', 'export-pending'].includes(r.stage))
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

    const cache = sessionFileCache.current;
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
  }, [transport, signaling, currentRouteRef]);

  const dataOpen = connectionState === 'connected' && transport?.channel.readyState === 'open';
  const authorizedTransport =
    canOffer &&
    pair?.session.sessionId === transport?.session.sessionId &&
    pair?.actorId === transport?.actorId;
  const batchRunning = batchSnapshot?.stage === 'transferring';
  const peerLabel =
    pair?.actorId === pair?.session.ownerId ? pair?.session.guestLabel : pair?.session.ownerLabel;
  const saved =
    progress &&
    (lastSaved === progress.transferId ||
      batchSnapshot?.entries.some(
        item => item.transferId === progress.transferId && item.stage === 'saved'
      ));
  const displayProgress =
    progress?.stage === 'verified' && saved ? { ...progress, stage: 'saved' as const } : progress;
  const hasTransport = !!transport || (pair?.session.state === 'paired' && hadTransport);
  const showTransfer = pair?.session.state === 'paired' && !!(hasTransport || progress);
  const fileActive = isTransferActive(progress);
  const isTransferring = batchRunning || fileActive;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('transferring', isTransferring);
    }
    if (isTransferring) {
      void wakeLock.current.acquire();
    } else {
      wakeLock.current.release();
    }
  }, [isTransferring]);

  const batchWorking =
    showTransfer &&
    !!batchSnapshot &&
    ['authorizing', 'awaiting-consent', 'choosing-directory', 'transferring'].includes(
      batchSnapshot.stage
    );
  const partOfBatch = !!batchSnapshot?.entries.some(
    item => item.transferId === progress?.transferId
  );
  const visibleBatch =
    (batchWorking || !progress || partOfBatch) &&
    !(
      fileActive &&
      !batchWorking &&
      batchSnapshot &&
      ['cancelled', 'rejected'].includes(batchSnapshot.stage)
    )
      ? batchSnapshot
      : null;
  const currentFile = transfer?.currentFile;
  const displayedFile =
    currentFile && currentFile.transferId === progress?.transferId ? currentFile : undefined;
  const currentProgress = batchWorking && !partOfBatch ? null : displayProgress;
  const isPaired = pair?.session.state === 'paired';

  const autoResumedNotice =
    autoResumedPercent !== null
      ? format(t.app.autoResumedNotice, { percent: autoResumedPercent })
      : null;

  const clearBeforePeerClose = useCallback((cancelActive: boolean) => {
    textController.current = null;
    if (cancelActive) {
      void transferRef.current?.cancel(true).catch(() => {});
    }
  }, []);

  const workspaceProps: TransferWorkspaceProps = {
    paired: isPaired,
    peerName: peerLabel,
    canOffer: !!authorizedTransport && !!dataOpen && !fileActive && !!batch,
    canAuthorizeResume: !!authorizedTransport && !!dataOpen && !!batch,
    canSelect: !!batch && !batchWorking,
    dataOpen: !!dataOpen,
    canChooseDirectory: canChooseReceiveDirectory(),
    pendingFiles,
    onFilesSelected: selection => {
      if (!selection) return;
      const added = Array.from(selection);
      if (pendingFiles.length + added.length > BATCH_MAX_FILES) {
        setStorageError('BATCH_FILE_LIMIT');
        return;
      }
      setStorageError('');
      setPendingFiles(curr => [...curr, ...added]);
    },
    onRemovePendingFile: index => setPendingFiles(curr => curr.filter((_, i) => i !== index)),
    onClearPendingFiles: () => setPendingFiles([]),
    onSendBatch: async () => {
      if (!batch || pendingFiles.length === 0) return;
      setStorageError('');
      const filesToSend = pendingFiles;
      try {
        await batch.offer(filesToSend);
        setPendingFiles([]);
      } catch (err) {
        setStorageError(mapTransferErrorCode(err, 'BATCH_OFFER_FAILED'));
      }
    },
    onSendText: async text => {
      if (!textController.current) throw new Error('NOT_READY');
      await textController.current.sendText(text);
    },
    lastReceivedText,
    snapshot: visibleBatch,
    progress: currentProgress,
    fileName: partOfBatch ? undefined : displayedFile?.name,
    direction: visibleBatch?.direction ?? displayedFile?.direction,
    resumeRequest,
    unfinishedRecords,
    remoteResumeFiles,
    isPaused: !!batch?.isPaused || currentProgress?.stage === 'paused',
    autoResumedNotice,
    onAcceptBatch: async () => {
      if (!batch) return;
      setStorageError('');
      try {
        await batch.accept();
      } catch (err) {
        setStorageError(mapTransferErrorCode(err, 'BATCH_FAILED'));
      }
    },
    onRejectBatch: () => batch?.reject(),
    onPause: () => transfer?.pause(),
    onContinue: () => transfer?.continueCurrent(),
    onCancel: async keep => {
      const batchBusy =
        !!batch &&
        !!visibleBatch &&
        !['done', 'cancelled', 'rejected'].includes(visibleBatch.stage);
      if (batchBusy) await batch.cancel(keep);
      else await transfer?.cancel(keep);
      if (!keep) {
        setBatchSnapshot(null);
        setProgress(null);
      }
    },
    onPreview: async (entry: BatchItem) => {
      setStorageError('');
      try {
        const incoming = visibleBatch?.direction === 'receive';
        if (incoming) {
          const dir = batch?.currentDirectory;
          if (dir) {
            const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
            const file = await handle.getFile();
            setPreview({
              file,
              name: entry.savedFileName ?? entry.name,
              mimeType: file.type || ''
            });
            return;
          }
          const fallbackFile = await historyStorage?.getFile(entry.transferId);
          if (!fallbackFile) {
            throw new Error('PARTIAL_FILE_MISSING');
          }
          setPreview({
            file: fallbackFile,
            name: entry.savedFileName ?? entry.name,
            mimeType: fallbackFile.type || ''
          });
        } else {
          const file = batch?.getFile(entry.transferId);
          if (!file) {
            throw new Error('PARTIAL_FILE_MISSING');
          }
          setPreview({
            file,
            name: file.name,
            mimeType: file.type || ''
          });
        }
      } catch (err) {
        setStorageError(mapTransferErrorCode(err, 'PARTIAL_FILE_MISSING'));
      }
    },
    onOpenFolder: async () => {
      setStorageError('');
      try {
        if ('showOpenFilePicker' in window) {
          const picker = Reflect.get(window, 'showOpenFilePicker') as
            ((opts?: { startIn?: FileSystemDirectoryHandle }) => Promise<unknown>) | undefined;
          if (picker) {
            await picker(batch?.currentDirectory ? { startIn: batch.currentDirectory } : undefined);
          }
        }
      } catch (err) {
        if ((err as { name?: string } | null)?.name !== 'AbortError') {
          setStorageError(mapTransferErrorCode(err, 'DIRECTORY_PICK_FAILED'));
        }
      }
    },
    onRetrySave: () => batch?.retrySave(),
    onResumeQueue: () => batch?.resumeQueue(),
    onStartNew: () => {
      setBatchSnapshot(null);
      setProgress(null);
      setAutoResumedPercent(null);
      setStorageError('');
      setResumeError('');
      setWrongFileName(undefined);
    },
    onResumeRecord: async record => {
      if (!batch) return;
      if (batch.snapshot && ['done', 'cancelled', 'rejected'].includes(batch.snapshot.stage)) {
        setBatchSnapshot(null);
      }
      setResumeError('');
      try {
        await batch.resumeRecord(record);
      } catch (err) {
        setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
      }
    },
    onDiscardRecord: async transferId => {
      if (!historyStorage) return;
      setResumeError('');
      try {
        await historyStorage.discard(transferId);
        await refreshUnfinished(historyStorage);
      } catch (err) {
        setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
      }
    },
    onSelectAndResume: async file => {
      if (!transfer || !resumeRequest) return;
      setResumeError('');
      setWrongFileName(undefined);
      try {
        await transfer.resume(file, resumeRequest);
      } catch (err) {
        const code = mapTransferErrorCode(err, 'TRANSFER_FAILED');
        if (code === 'SOURCE_MISMATCH') setWrongFileName(file.name);
        setResumeError(code);
      }
    },
    onRejectResume: () => {
      try {
        if (resumeRequest) transfer?.reject(resumeRequest.manifest.transferId);
      } catch {
        // ignore reject error if channel already closed
      }
      setResumeRequest(null);
      setResumeError('');
      setWrongFileName(undefined);
    },
    resumeError,
    wrongFileName,
    workspaceError: storageError,
    onDismissResumeError: () => {
      setResumeError('');
      setWrongFileName(undefined);
    },
    onDismissWorkspaceError: () => setStorageError('')
  };

  return {
    canOffer,
    dataOpen,
    transfer,
    progress,
    displayProgress,
    batchRunning,
    fileActive,
    peerLabel,
    isPaired,
    preview,
    setPreview,
    workspaceProps,
    clearBeforePeerClose
  };
}
