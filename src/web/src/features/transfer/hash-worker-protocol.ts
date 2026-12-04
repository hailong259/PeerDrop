export type HashWorkerRequest =
  | { op: 'init' }
  | { op: 'chunk'; buffer: ArrayBuffer }
  | { op: 'digest' }
  | { op: 'hashFile'; file: Blob };

export type HashWorkerResponse =
  | { kind: 'progress'; bytes: number }
  | { kind: 'buffer'; bufferBytes: number }
  | { kind: 'chunk-ack'; bytes: number }
  | { kind: 'hash'; hash: string }
  | { kind: 'error'; error: string };
