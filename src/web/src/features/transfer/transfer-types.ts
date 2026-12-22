import type { FrameCodec } from './framing';
import type { LiveExportHandle } from '../storage/live-export';
import type {
  ControlMessage,
  FileManifest,
  ResumeAvailableEntry,
  TransferProgress,
  TransferStage
} from './protocol-types';
import type { ReceiveBlock } from './receive';
import type { ControlEvent } from './resume';
import type { AsyncStreamingHasher } from './streaming-hasher';
import type { StoragePort, TransferRecord } from '../storage/storage-types';
import type { TransferPermit } from '../pairing/session-types';
import type { BatchMessage } from './batch-types';
import type { TextMessage } from './text-protocol';

export const MAX_PENDING_COMMITS = 4;
export const RELAY_MAX_BYTES = 314_572_800;

export interface TransferMetrics {
  engineBufferBytes: number;
  maxEngineBufferBytes: number;
  outstandingBytes: number;
  maxOutstandingBytes: number;
  bufferWaits: number;
  binaryFramesSent: number;
  maxHashBufferBytes: number;
  maxStorageBufferBytes: number;
}

export interface TransferDependencies {
  channel: RTCDataChannel;
  epoch: string;
  storage: StoragePort;
  authorization: { sessionId: string; localActorId: string; remoteActorId: string };
  authorizeOffer: (transferId: string) => Promise<TransferPermit>;
  onOffer: (manifest: FileManifest) => void;
  onProgress: (progress: TransferProgress) => void;
  onResumeOffer?: (record: TransferRecord) => void;
  onResumeAvailable?: (files: ResumeAvailableEntry[]) => void;
  onBatchMessage?: (message: BatchMessage) => void;
  onTextMessage?: (message: TextMessage) => void;
  getRoute?: () => 'LAN' | 'P2P' | 'TURN';
  onKeepaliveTimeout?: () => void;
  onProtocolUnavailable?: (code: string) => void;
  allowIncomingOffer?: (manifest: FileManifest) => boolean;
  batchPermitIdFor?: (transferId: string) => string | undefined;
  allowIncomingBatchOffer?: (manifest: FileManifest, permitId: string) => boolean;
  canAuthorize?: () => boolean;
  maxMessageBytes?: number;
  openLiveExport?: (
    manifest: FileManifest,
    durableOffset: number,
    signal?: AbortSignal
  ) => Promise<LiveExportHandle | null>;
  prepare?: (
    file: File,
    signal: AbortSignal,
    onProgress: (bytes: number) => void
  ) => Promise<FileManifest>;
}

export interface TransferController {
  readonly metrics: TransferMetrics;
  readonly progress: TransferProgress | null;
  readonly currentFile: { transferId: string; name: string; direction: 'send' | 'receive' } | null;
  readonly protocolMessageLimit: number;
  waitForProtocol(signal?: AbortSignal): Promise<void>;
  sendBatch(message: BatchMessage): void;
  sendText(message: TextMessage): void;
  sendResumeAvailable(files: ResumeAvailableEntry[]): void;
  offer(file: File, transferId?: string): Promise<void>;
  onPermit(permit: TransferPermit): void;
  accept(id: string): Promise<void>;
  reject(id: string, code?: string): void;
  requestResume(record: TransferRecord): Promise<void>;
  resume(file: File, record: TransferRecord): Promise<void>;
  handleControlEvent(event: ControlEvent): void;
  pause(): void;
  continueCurrent(): void;
  cancel(keepPartial: boolean): Promise<void>;
  probeLiveness?(timeoutMs?: number): Promise<boolean>;
  dispose(): void;
}

export interface Active {
  id: string;
  mode: 'send' | 'receive';
  manifest?: FileManifest;
  file?: File;
  abort: AbortController;
  stage: TransferStage;
  queued: number;
  received: number;
  durable: number;
  credit: number;
  nextReceiveOffset: number;
  pendingCommits: number;
  pendingCommitBytes: number;
  commitChain: Promise<void>;
  accepted: boolean;
  accepting: boolean;
  stored: boolean;
  paused: boolean;
  block?: ReceiveBlock;
  resuming?: boolean;
  record?: TransferRecord;
  storagePending?: boolean;
  cancelKeep?: boolean;
  cleanup?: Promise<void>;
  interrupting?: Promise<void>;
  senderHasher?: AsyncStreamingHasher;
  receiverHasher?: AsyncStreamingHasher;
  resumeHashPromise?: Promise<string>;
  frameCodec?: FrameCodec;
  frameCodecMaxMessage?: number;
  liveExport?: LiveExportHandle;
  liveExportBytes: number;
}

export type PermitMessage = Extract<
  ControlMessage,
  { type: 'FILE_OFFER' | 'RESUME_OFFER' | 'RESUME_ACCEPT' }
>;

export const isTerminalStage = (stage: TransferStage) =>
  ['verified', 'saved', 'export-pending', 'cancelled', 'failed'].includes(stage);

export interface TransferContext {
  readonly deps: TransferDependencies;
  maxMessage: number;
  readonly changes: EventTarget;
  readonly lifetime: AbortController;
  readonly metrics: TransferMetrics;
  readonly disposed: boolean;
  active?: Active;
  ensureAuthority(): void;
  newActive(id: string, mode: 'send' | 'receive', manifest?: FileManifest): Active;
  current(a: Active): void;
  busy(): boolean;
  publish(): void;
  changed(): void;
  control(value: ControlMessage): void;
  identity(a: Active): { epoch: string; transferId: string };
  setMemory(key: string, bytes: number): void;
  code(error: unknown): string;
  fail(code: string, notify?: boolean): void;
  afterAbortedStorage(a: Active): Promise<void>;
  waitForProtocol(signal?: AbortSignal): Promise<void>;
  enqueue(work: () => Promise<void>): void;
}
