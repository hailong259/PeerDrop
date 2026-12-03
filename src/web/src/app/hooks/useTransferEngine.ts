import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionRouteType } from '../../features/connection/route-inspection';
import type { BatchOfferPermit, TransferPermit } from '../../features/pairing/session-types';
import type { SignalingClient } from '../../features/pairing/signalr-client';
import type { TransferRecord } from '../../features/storage/storage-types';
import type { BatchController } from '../../features/transfer/batch-controller';
import type { BatchSnapshot } from '../../features/transfer/batch-types';
import { UiProgressCoalescer } from '../../features/transfer/progress';
import type {
  ResumeAvailableEntry,
  TransferProgress
} from '../../features/transfer/protocol-types';
import { SessionFileCache } from '../../features/transfer/session-file-cache';
import type { TextTransferController } from '../../features/transfer/text-controller';
import type { TransferController } from '../../features/transfer/transfer-controller';
import { isTransferActive } from '../../features/transfer/transfer-state';
import {
  initializeTransferRuntime,
  type TransferEngineCallbacks,
  type TransferSessionMutableState
} from './transfer-engine-wiring';
import type { ActiveTransport, PairState } from './usePeerConnection';

interface UseTransferEngineOptions extends TransferEngineCallbacks {
  signaling: SignalingClient;
  pair: PairState | null;
  transport: ActiveTransport | null;
  cohortRef: { current: string };
  currentRouteRef: { current: ConnectionRouteType };
  maxMessageBytes: () => number;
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
  onRemoveRemoteResume,
  onKeepaliveTimeout
}: UseTransferEngineOptions) {
  const transferRef = useRef<TransferController | null>(null);
  const batchRef = useRef<BatchController | null>(null);
  const textController = useRef<TextTransferController | null>(null);
  const sessionFileCache = useRef<SessionFileCache | null>(null);
  const prevSessionIdRef = useRef('');
  const rememberedBatchIdRef = useRef('');
  const currentPair = useRef(pair);
  const maxMessageBytesRef = useRef(maxMessageBytes);
  const callbacksRef = useRef<TransferEngineCallbacks>({
    onClearPendingFiles,
    onSetResumeRequest,
    onSetRemoteResumeFiles,
    onSetAutoResumedPercent,
    onSetResumeError,
    onSetWrongFileName,
    onRemoveRemoteResume,
    onKeepaliveTimeout
  });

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

  useEffect(() => {
    callbacksRef.current = {
      onClearPendingFiles,
      onSetResumeRequest,
      onSetRemoteResumeFiles,
      onSetAutoResumedPercent,
      onSetResumeError,
      onSetWrongFileName,
      onRemoveRemoteResume,
      onKeepaliveTimeout
    };
  }, [
    onClearPendingFiles,
    onKeepaliveTimeout,
    onRemoveRemoteResume,
    onSetAutoResumedPercent,
    onSetRemoteResumeFiles,
    onSetResumeError,
    onSetResumeRequest,
    onSetWrongFileName
  ]);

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

    const runtime: TransferSessionMutableState = {
      active: true,
      engine: undefined,
      adapter: undefined,
      client: undefined,
      textCtrl: undefined,
      lastReceiveState: null,
      batchTerminal: false
    };

    const cache = getSessionCache();
    const permits: TransferPermit[] = [];
    const batchPermits: BatchOfferPermit[] = [];
    const sessionId = transport.session.sessionId;

    const ui = new UiProgressCoalescer(value => {
      if (runtime.active) {
        setProgress(value);
        if (!isTransferActive(value)) callbacksRef.current.onSetResumeRequest(null);
      }
    });

    const off = signaling.on('FileOfferAuthorized', permit => {
      if (runtime.engine) runtime.engine.onPermit(permit);
      else if (permits.length < 2) permits.push(permit);
    });
    const offBatch = signaling.on('BatchOfferAuthorized', permit => {
      if (runtime.adapter) runtime.adapter.batch.onPermit(permit);
      else if (batchPermits.length < 2) batchPermits.push(permit);
    });

    void initializeTransferRuntime({
      transport,
      signaling,
      cache,
      ui,
      permits,
      batchPermits,
      refs: {
        transferRef,
        batchRef,
        textController,
        currentPair,
        maxMessageBytesRef,
        rememberedBatchIdRef,
        currentRouteRef,
        callbacksRef
      },
      setters: {
        setTransfer,
        setBatch,
        setBatchSnapshot,
        setProgress,
        setLastSaved,
        setStorageError,
        setLastReceivedText
      },
      runtime
    });

    return () => {
      runtime.active = false;
      off();
      offBatch();
      ui.stop();
      if (
        !runtime.batchTerminal &&
        runtime.lastReceiveState &&
        runtime.lastReceiveState.durableOffset > 0 &&
        currentPair.current?.session.sessionId === sessionId &&
        currentPair.current?.session.state === 'paired'
      ) {
        cache.setInterrupted(sessionId, runtime.lastReceiveState.transferId);
      }
      runtime.adapter?.dispose();
      runtime.client?.dispose();
      rememberedBatchIdRef.current = '';
      if (textController.current === runtime.textCtrl) textController.current = null;
      if (transferRef.current === runtime.engine) transferRef.current = null;
      if (batchRef.current === runtime.adapter?.batch) batchRef.current = null;
      setTransfer(null);
      setBatch(null);
    };
  }, [transport, signaling, currentRouteRef]);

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

export type { ResumeAvailableEntry, TransferRecord };
