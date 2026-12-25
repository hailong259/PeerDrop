import type {
  BlockRecord,
  JournalPort,
  LockedFile,
  StorageIo,
  TransferRecord
} from '../../src/features/storage/storage-types';

// In-memory LockedFile and JournalPort fakes for storage pipeline tests.
// Every operation logs a start event, awaits the configurable delay hook,
// then applies its effect and logs an end event. A hook that throws aborts
// the operation without applying it, which simulates a crash at that point.

export type FakeFileOp = 'read' | 'write' | 'flush' | 'size' | 'truncate';
export type FakeJournalOp =
  'get' | 'list' | 'put' | 'block' | 'commit' | 'commitMany' | 'rollback' | 'remove';
export type FakeOp = FakeFileOp | FakeJournalOp;

export interface FakeOpDetail {
  transferId?: string;
  offset?: number;
  length?: number;
  /** Block indexes involved (write offset block, or journal block records). */
  indexes?: number[];
}

export interface FakeEvent extends FakeOpDetail {
  seq: number;
  op: FakeOp;
  phase: 'start' | 'end' | 'error';
}

export type FakeDelay = (op: FakeOp, detail: FakeOpDetail) => void | Promise<void>;

export interface JournalTransaction {
  seq: number;
  kind: 'put' | 'commit' | 'commitMany' | 'rollback' | 'remove';
  transferId: string;
  record?: TransferRecord;
  blocks: BlockRecord[];
}

export class FakeLog {
  readonly events: FakeEvent[] = [];
  private seq = 0;
  push(op: FakeOp, phase: FakeEvent['phase'], detail: FakeOpDetail) {
    const event: FakeEvent = { seq: this.seq++, op, phase, ...detail };
    this.events.push(event);
    return event.seq;
  }
  /** Events filtered by op and phase, in call order. */
  find(op: FakeOp, phase: FakeEvent['phase'] = 'end') {
    return this.events.filter(e => e.op === op && e.phase === phase);
  }
  /** Compact `op:phase` labels, for readable order assertions. */
  labels() {
    return this.events.map(e => `${e.op}:${e.phase}`);
  }
}

const BLOCK_BYTES = 1048576;

async function run<T>(
  log: FakeLog,
  delay: FakeDelay,
  op: FakeOp,
  detail: FakeOpDetail,
  apply: () => T
): Promise<T> {
  log.push(op, 'start', detail);
  try {
    await delay(op, detail);
    const value = apply();
    log.push(op, 'end', detail);
    return value;
  } catch (error) {
    log.push(op, 'error', detail);
    throw error;
  }
}

export class FakeLockedFile implements LockedFile {
  private buffer = new Uint8Array(0);
  private length = 0;
  closed = false;
  released = false;
  constructor(
    readonly name: string,
    private log = new FakeLog(),
    private delay: FakeDelay = () => {}
  ) {}
  /** Copy of the current file contents. */
  bytes() {
    return this.buffer.slice(0, this.length);
  }
  /** Replace the contents without logging or delay (test setup and reopen). */
  seed(bytes: Uint8Array) {
    this.buffer = bytes.slice();
    this.length = bytes.length;
  }
  private ensure(size: number) {
    if (size <= this.buffer.length) return;
    const next = new Uint8Array(Math.max(size, this.buffer.length * 2));
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }
  private open() {
    if (this.closed) throw new Error('HANDLE_CLOSED');
  }
  read(bytes: Uint8Array, offset: number) {
    return run(this.log, this.delay, 'read', { offset, length: bytes.length }, () => {
      this.open();
      const n = Math.max(0, Math.min(bytes.length, this.length - offset));
      bytes.set(this.buffer.subarray(offset, offset + n));
      return n;
    });
  }
  write(bytes: Uint8Array, offset: number) {
    // Copy now: the caller may reuse its buffer before a delayed write applies.
    const copy = bytes.slice();
    const detail = {
      offset,
      length: copy.length,
      indexes: [Math.floor(offset / BLOCK_BYTES)]
    };
    return run(this.log, this.delay, 'write', detail, () => {
      this.open();
      this.ensure(offset + copy.length);
      this.buffer.set(copy, offset);
      this.length = Math.max(this.length, offset + copy.length);
      return copy.length;
    });
  }
  flush() {
    return run(this.log, this.delay, 'flush', {}, () => this.open());
  }
  size() {
    return run(this.log, this.delay, 'size', {}, () => this.length);
  }
  truncate(size: number) {
    return run(this.log, this.delay, 'truncate', { length: size }, () => {
      this.open();
      this.ensure(size);
      if (size < this.length) this.buffer.fill(0, size, this.length);
      this.length = size;
    });
  }
  closeHandle() {
    this.closed = true;
  }
  snapshot() {
    return Promise.resolve(new File([this.bytes()], this.name));
  }
  release() {
    this.closed = true;
    this.released = true;
    return Promise.resolve();
  }
}

/**
 * JournalPort fake. Writing operations apply atomically after their delay and
 * are appended to `transactions`. `commitMany` anticipates the grouped commit
 * that later tasks add to JournalPort.
 */
export class FakeJournal implements JournalPort {
  readonly records = new Map<string, TransferRecord>();
  readonly blocks = new Map<string, BlockRecord>();
  readonly transactions: JournalTransaction[] = [];
  private txSeq = 0;
  constructor(
    private log = new FakeLog(),
    private delay: FakeDelay = () => {}
  ) {}
  /** Committed commit/commitMany transactions, in commit order. */
  commitTransactions() {
    return this.transactions.filter(t => t.kind === 'commit' || t.kind === 'commitMany');
  }
  private tx(
    kind: JournalTransaction['kind'],
    transferId: string,
    record?: TransferRecord,
    blocks: BlockRecord[] = []
  ) {
    this.transactions.push({
      seq: this.txSeq++,
      kind,
      transferId,
      record: record && structuredClone(record),
      blocks: structuredClone(blocks)
    });
  }
  get(id: string) {
    return run(this.log, this.delay, 'get', { transferId: id }, () =>
      structuredClone(this.records.get(id) ?? null)
    );
  }
  list() {
    return run(this.log, this.delay, 'list', {}, () => structuredClone([...this.records.values()]));
  }
  put(record: TransferRecord) {
    const copy = structuredClone(record),
      id = copy.manifest.transferId;
    return run(this.log, this.delay, 'put', { transferId: id }, () => {
      this.records.set(id, copy);
      this.tx('put', id, copy);
    });
  }
  block(id: string, index: number) {
    return run(this.log, this.delay, 'block', { transferId: id, indexes: [index] }, () =>
      structuredClone(this.blocks.get(`${id}:${index}`) ?? null)
    );
  }
  commit(record: TransferRecord, block: BlockRecord) {
    return this.write('commit', record, [block]);
  }
  commitMany(record: TransferRecord, blocks: BlockRecord[]) {
    return this.write('commitMany', record, blocks);
  }
  private write(kind: 'commit' | 'commitMany', record: TransferRecord, blocks: BlockRecord[]) {
    const copy = structuredClone(record),
      copies = structuredClone(blocks),
      id = copy.manifest.transferId;
    const detail = { transferId: id, indexes: copies.map(b => b.index) };
    return run(this.log, this.delay, kind, detail, () => {
      for (const block of copies) this.blocks.set(`${block.transferId}:${block.index}`, block);
      this.records.set(id, copy);
      this.tx(kind, id, copy, copies);
    });
  }
  rollback(record: TransferRecord) {
    const copy = structuredClone(record),
      id = copy.manifest.transferId;
    return run(this.log, this.delay, 'rollback', { transferId: id }, () => {
      for (const [key, block] of this.blocks)
        if (block.transferId === id && block.index >= copy.checkpoint.nextBlockIndex)
          this.blocks.delete(key);
      this.records.set(id, copy);
      this.tx('rollback', id, copy);
    });
  }
  remove(id: string) {
    return run(this.log, this.delay, 'remove', { transferId: id }, () => {
      this.records.delete(id);
      for (const [key, block] of this.blocks) if (block.transferId === id) this.blocks.delete(key);
      this.tx('remove', id);
    });
  }
}

/** Delay hook that waits a fixed number of milliseconds per op (0 or missing = no wait). */
export function delayByOp(ms: Partial<Record<FakeOp, number>>): FakeDelay {
  return op => {
    const wait = ms[op];
    return wait ? new Promise<void>(resolve => setTimeout(resolve, wait)) : undefined;
  };
}

/**
 * Shared log, file store, and journal. `io` opens one FakeLockedFile per
 * locator, with an exclusive lock like the OPFS Web Lock.
 */
export function storageFakes(delay: FakeDelay = () => {}) {
  const log = new FakeLog(),
    journal = new FakeJournal(log, delay),
    files = new Map<string, FakeLockedFile>();
  const io: StorageIo = {
    open: (_id, locator, create) => {
      const existing = files.get(locator);
      if (existing && !existing.released) return Promise.reject(new Error('STORAGE_LOCKED'));
      if (!existing && !create) return Promise.reject(new Error('PARTIAL_NOT_FOUND'));
      const file = new FakeLockedFile(locator, log, delay);
      if (existing) file.seed(existing.bytes());
      files.set(locator, file);
      return Promise.resolve(file);
    },
    remove: locator => {
      files.delete(locator);
      return Promise.resolve();
    }
  };
  return { log, journal, files, io };
}
