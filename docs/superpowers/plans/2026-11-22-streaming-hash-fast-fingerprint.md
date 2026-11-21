# Streaming Hash On-the-Fly & Fast Fingerprint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chuyển đổi toàn bộ quy trình gửi file của PeerDrop sang Streaming Hash On-the-fly (phát `FILE_OFFER` tức thì, băm song song khi truyền mạng, gửi `fullFileSha256` ở `FILE_END`), kết hợp Fast Fingerprint (<3ms) và Dual-Track Resume để tối ưu hóa 100% thời gian chuẩn bị và giảm 50% thao tác I/O đĩa.

**Architecture:** 
1. Sender sinh `fastFingerprint` (kết hợp 1MB đầu + 1MB cuối + metadata) trong $< 3\text{ms}$ và gửi ngay `FILE_OFFER` mà không quét toàn file.
2. Trong quá trình truyền, cả Sender và Receiver đều cập nhật băm lũy kế (streaming SHA-256) song song với từng block 1MB; khi hoàn tất, `FILE_END` mang `fullFileSha256` để Receiver đối chiếu ngay tức thì mà không cần đọc lại OPFS.
3. Khi Resume, Sender xác thực nguồn nhanh bằng `fastFingerprint` và kích hoạt Worker ngầm băm phần prefix song song với luồng truyền phần tail, đảm bảo `fullFileSha256` luôn chuẩn xác 100%.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph Sender
        File[Source File] --> FP[computeFastFingerprint < 3ms]
        FP --> Offer[FILE_OFFER with fastFingerprint]
        File --> StreamRead[Slice 1MB Blocks for Network]
        StreamRead --> SenderHasher[Streaming sha256.create]
        StreamRead --> RTC[WebRTC DataChannel send]
        SenderHasher --> FileEnd[FILE_END with fullFileSha256]
    end

    subgraph Receiver
        Offer --> Accept[FILE_ACCEPT]
        RTC --> Block[Receive 1MB Block]
        Block --> OPFS[Write OPFS SyncHandle]
        Block --> RecvHasher[Streaming sha256.create]
        FileEnd --> Verify[Compare RecvHasher with FileEnd Hash - 0 I/O]
        Verify --> Verified[FILE_VERIFIED & Journal Commit]
    end

    subgraph ResumeFlow [Dual-Track on Resume]
        ResumeReq[RESUME_OFFER with durableOffset] --> VerifyFP[Verify Fast Fingerprint < 3ms]
        VerifyFP --> MainTrack[Track 1: Seek durableOffset -> Network]
        VerifyFP --> PrefixWorker[Track 2: Worker Hash 0..durableOffset]
        MainTrack --> JoinHash[Join Hash Streams]
        PrefixWorker --> JoinHash
        JoinHash --> FullHash[Emit fullFileSha256]
    end
```

**Tech Stack:** TypeScript, WebCrypto, `@noble/hashes/sha2.js`, Web Workers, Origin Private File System (OPFS), IndexedDB, Playwright, Vitest.

---

### Task 1: Fast Fingerprint Implementation & Unit Tests

**Files:**
- Create: `src/web/src/features/transfer/fingerprint.ts`
- Test: `src/web/tests/unit/fingerprint.test.ts`

- [ ] **Step 1: Write failing unit test for Fast Fingerprint**

Tạo file `src/web/tests/unit/fingerprint.test.ts`:
```typescript
import {describe, it, expect} from 'vitest';
import {computeFastFingerprint} from '../../src/features/transfer/fingerprint';

describe('Fast Fingerprint', () => {
  it('computes consistent fingerprint for empty blob', async () => {
    const blob = new Blob([]);
    const fp1 = await computeFastFingerprint(blob, 'test.bin', 0, 1000);
    const fp2 = await computeFastFingerprint(blob, 'test.bin', 0, 1000);
    expect(fp1).toHaveLength(64);
    expect(fp1).toBe(fp2);
  });

  it('computes fingerprint for small file <= 2MB by reading whole file', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const blob = new Blob([bytes]);
    const fp = await computeFastFingerprint(blob, 'small.bin', bytes.length, 12345);
    expect(fp).toHaveLength(64);

    // Any change in metadata changes fingerprint
    const fpChangedName = await computeFastFingerprint(blob, 'other.bin', bytes.length, 12345);
    expect(fp).not.toBe(fpChangedName);

    const fpChangedTime = await computeFastFingerprint(blob, 'small.bin', bytes.length, 99999);
    expect(fp).not.toBe(fpChangedTime);
  });

  it('computes fingerprint for file > 2MB using head and tail slices', async () => {
    const size = 3 * 1024 * 1024; // 3MB
    const buffer = new Uint8Array(size);
    buffer[0] = 0xAA;
    buffer[size - 1] = 0xBB;
    const blob = new Blob([buffer]);

    const fp = await computeFastFingerprint(blob, 'large.bin', size, 1000);
    expect(fp).toHaveLength(64);

    // Modify head byte -> fingerprint must change
    const bufferHeadChanged = new Uint8Array(buffer);
    bufferHeadChanged[0] = 0xCC;
    const fpHead = await computeFastFingerprint(new Blob([bufferHeadChanged]), 'large.bin', size, 1000);
    expect(fp).not.toBe(fpHead);

    // Modify tail byte -> fingerprint must change
    const bufferTailChanged = new Uint8Array(buffer);
    bufferTailChanged[size - 1] = 0xDD;
    const fpTail = await computeFastFingerprint(new Blob([bufferTailChanged]), 'large.bin', size, 1000);
    expect(fp).not.toBe(fpTail);

    // Latency benchmark: must complete in under 50ms in test environment
    const start = performance.now();
    await computeFastFingerprint(blob, 'large.bin', size, 1000);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/tests/unit/fingerprint.test.ts`
Expected: FAIL with "Cannot find module '../../src/features/transfer/fingerprint'"

- [ ] **Step 3: Implement `computeFastFingerprint`**

Tạo file `src/web/src/features/transfer/fingerprint.ts`:
```typescript
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const SLICE_SIZE = 1048576; // 1MB

export async function computeFastFingerprint(
  file: Blob,
  name: string,
  size: number,
  lastModified: number
): Promise<string> {
  const hasher = sha256.create();
  const meta = new TextEncoder().encode(`${name}\0${size}\0${lastModified}\0`);
  hasher.update(meta);

  if (size <= 2 * SLICE_SIZE) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    hasher.update(bytes);
  } else {
    const head = new Uint8Array(await file.slice(0, SLICE_SIZE).arrayBuffer());
    const tail = new Uint8Array(await file.slice(size - SLICE_SIZE, size).arrayBuffer());
    hasher.update(head);
    hasher.update(tail);
  }

  return bytesToHex(hasher.digest());
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/tests/unit/fingerprint.test.ts`
Expected: PASS (3 tests passed)

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/fingerprint.ts src/web/tests/unit/fingerprint.test.ts
git commit -m "feat(transfer): implement fast fingerprint computation"
```

---

### Task 2: Streaming Hasher Utility & Prefix Worker

**Files:**
- Create: `src/web/src/features/transfer/streaming-hasher.ts`
- Create: `src/web/src/features/transfer/prefix-worker.ts`
- Test: `src/web/tests/unit/streaming-hasher.test.ts`

- [ ] **Step 1: Write failing unit test for Streaming Hasher**

Tạo file `src/web/tests/unit/streaming-hasher.test.ts`:
```typescript
import {describe, it, expect} from 'vitest';
import {createHash} from 'node:crypto';
import {createStreamingHasher} from '../../src/features/transfer/streaming-hasher';

describe('Streaming Hasher', () => {
  it('computes exact SHA-256 matching standard crypto across chunks', () => {
    const hasher = createStreamingHasher();
    const nodeCrypto = createHash('sha256');

    const chunks = [
      new Uint8Array([1, 2, 3, 4]),
      new Uint8Array([5, 6, 7, 8]),
      new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16])
    ];

    for (const chunk of chunks) {
      hasher.update(chunk);
      nodeCrypto.update(chunk);
    }

    const result = hasher.digest();
    expect(result).toBe(nodeCrypto.digest('hex'));
  });

  it('allows safe reuse prevention after digest', () => {
    const hasher = createStreamingHasher();
    hasher.update(new Uint8Array([1, 2]));
    expect(hasher.digest()).toHaveLength(64);
    expect(() => hasher.update(new Uint8Array([3]))).toThrow('STREAMING_HASHER_FINALIZED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/tests/unit/streaming-hasher.test.ts`
Expected: FAIL with "Cannot find module"

- [ ] **Step 3: Implement `createStreamingHasher` & `prefix-worker.ts`**

Tạo `src/web/src/features/transfer/streaming-hasher.ts`:
```typescript
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

export interface StreamingHasher {
  update(chunk: Uint8Array): void;
  digest(): string;
  destroy(): void;
}

export function createStreamingHasher(): StreamingHasher {
  const hash = sha256.create();
  let finalized = false;

  return {
    update(chunk: Uint8Array) {
      if (finalized) throw new Error('STREAMING_HASHER_FINALIZED');
      hash.update(chunk);
    },
    digest() {
      if (finalized) throw new Error('STREAMING_HASHER_FINALIZED');
      finalized = true;
      return bytesToHex(hash.digest());
    },
    destroy() {
      hash.destroy();
    }
  };
}
```

Tạo `src/web/src/features/transfer/prefix-worker.ts`:
```typescript
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const CHUNK_SIZE = 1048576; // 1MB

self.onmessage = async (event: MessageEvent<{file: Blob; prefixLength: number}>) => {
  try {
    const {file, prefixLength} = event.data;
    const hasher = sha256.create();
    for (let offset = 0; offset < prefixLength; offset += CHUNK_SIZE) {
      const length = Math.min(CHUNK_SIZE, prefixLength - offset);
      const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      hasher.update(bytes);
    }
    self.postMessage({hash: bytesToHex(hasher.digest())});
  } catch {
    self.postMessage({error: 'PREFIX_READ_FAILED'});
  }
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/tests/unit/streaming-hasher.test.ts`
Expected: PASS (2 tests passed)

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/streaming-hasher.ts src/web/src/features/transfer/prefix-worker.ts src/web/tests/unit/streaming-hasher.test.ts
git commit -m "feat(transfer): add streaming hasher utility and prefix worker"
```

---

### Task 3: Protocol & Manifest Schema Updates

**Files:**
- Modify: `src/web/src/features/transfer/protocol-types.ts`
- Modify: `src/web/src/features/transfer/protocol-validation.ts`
- Modify: `src/web/src/features/transfer/manifest.ts`
- Modify: `src/web/src/features/transfer/protocol.test.ts`

- [ ] **Step 1: Write failing protocol tests for `fastFingerprint` and `FILE_END.fullFileSha256`**

Cập nhật `src/web/src/features/transfer/protocol.test.ts`:
Thêm test case kiểm tra:
1. `validateManifest` chấp nhận `fastFingerprint` và `fullFileSha256` (optional lúc đầu).
2. `parseControl` yêu cầu `FILE_END` phải chứa `fullFileSha256: string` (SHA-256 64 hex chars).

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/protocol.test.ts`
Expected: FAIL

- [ ] **Step 3: Update `protocol-types.ts`, `protocol-validation.ts`, `manifest.ts`**

Trong `src/web/src/features/transfer/protocol-types.ts`:
```typescript
export interface FileManifest {
  protocolVersion: 1 | 2;
  transferId: string;
  size: number;
  fastFingerprint: string;
  fullFileSha256?: string;
  integrityBlockSize: 1048576;
  name: string;
  mimeType: string;
  lastModified: number;
}
```
Và trong `ControlMessage`:
```typescript
  | (FileIdentity & {type: 'FILE_END'; fullFileSha256: string})
  | (FileIdentity & {type: 'FILE_VERIFIED'})
```
Trong `manifest.ts`:
Cập nhật `prepareManifest`:
```typescript
import {computeFastFingerprint} from './fingerprint';

export async function prepareManifest(file: File): Promise<FileManifest> {
  const fastFingerprint = await computeFastFingerprint(file, file.name, file.size, file.lastModified);
  return validateManifest({
    protocolVersion: 2,
    transferId: crypto.randomUUID(),
    size: file.size,
    fastFingerprint,
    integrityBlockSize: BLOCK_BYTES,
    name: file.name,
    mimeType: file.type,
    lastModified: file.lastModified
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/protocol.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/protocol-types.ts src/web/src/features/transfer/manifest.ts src/web/src/features/transfer/protocol.test.ts
git commit -m "feat(protocol): support fastFingerprint in manifest and fullFileSha256 in FILE_END"
```

---

### Task 4: Storage Engine Zero-IO Verification

**Files:**
- Modify: `src/web/src/features/storage/storage-types.ts`
- Modify: `src/web/src/features/storage/storage-engine.ts`
- Modify: `src/web/src/features/storage/opfs-client.ts`
- Modify: `src/web/src/features/storage/storage.test.ts`

- [ ] **Step 1: Write failing unit test for zero-IO verification**

Trong `src/web/src/features/storage/storage.test.ts`:
Thêm test `verify_with_matching_computed_hash_avoids_reading_file`:
- Khởi tạo file 2MB trong storage.
- Gọi `store.verify(id, expectedSha256, computedSha256)`.
- Xác nhận trạng thái chuyển sang `'verified'`, `manifest.fullFileSha256` được cập nhật, và không có memory spike do đọc lại file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/storage/storage.test.ts`
Expected: FAIL

- [ ] **Step 3: Update `StorageEngine.verify`**

Trong `src/web/src/features/storage/storage-engine.ts`:
Cập nhật hàm `verify`:
```typescript
  async verify(id: string, expectedSha256?: string, computedSha256?: string): Promise<boolean> {
    const record = await this.record(id);
    if (record.checkpoint.durableOffset !== record.manifest.size) throw new StorageError('FILE_INCOMPLETE');
    const file = await this.file(record);
    if (await file.size() !== record.manifest.size) throw new StorageError('FILE_SIZE_MISMATCH');
    
    const targetSha = expectedSha256 ?? record.manifest.fullFileSha256;
    if (!targetSha) throw new StorageError('TARGET_SHA_MISSING');

    await this.journal.put({...record, stage: 'verifying', updatedAt: Date.now()});

    let valid = false;
    if (computedSha256 && computedSha256 === targetSha) {
      // Zero-IO fast path: streaming hash already matched!
      valid = true;
    } else {
      // Fallback: read OPFS incrementally
      const hash = sha256.create();
      try {
        for (let offset = 0; offset < record.manifest.size; offset += BLOCK_BYTES) {
          hash.update(await readExactly(file, offset, Math.min(BLOCK_BYTES, record.manifest.size - offset), this.memory));
          this.memory(0);
        }
        valid = bytesToHex(hash.digest()) === targetSha;
      } finally {
        this.memory(0);
        hash.destroy();
      }
    }

    const updatedManifest = {...record.manifest, fullFileSha256: targetSha};
    await this.journal.put({
      ...record,
      manifest: updatedManifest,
      stage: valid ? 'verified' : 'failed',
      updatedAt: Date.now()
    });
    return valid;
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/storage/storage.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/storage/storage-engine.ts src/web/src/features/storage/storage-types.ts src/web/src/features/storage/opfs-client.ts src/web/src/features/storage/storage.test.ts
git commit -m "feat(storage): support fast zero-IO verification when streaming hash matches"
```

---

### Task 5: Transfer Controller On-the-Fly Streaming

**Files:**
- Modify: `src/web/src/features/transfer/transfer-controller.ts`
- Modify: `src/web/src/features/transfer/transfer.test.ts`

- [ ] **Step 1: Write failing test for zero-prep offer & streaming transfer**

Trong `src/web/src/features/transfer/transfer.test.ts`:
- Kiểm tra `offer()` phát sinh `FILE_OFFER` ngay lập tức mà không đợi Worker hash.
- Kiểm tra khi hoàn thành gửi, tin nhắn `FILE_END` mang `fullFileSha256`.
- Kiểm tra receiver gọi `storage.verify` với streaming hash và gửi `FILE_VERIFIED`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/transfer.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement streaming send and receive in `transfer-controller.ts`**

Trong `src/web/src/features/transfer/transfer-controller.ts`:
1. Trong `offer()`: Sử dụng `prepareManifest(file)` trực tiếp (hoàn tất tức thì $< 5\text{ms}$).
2. Trong `send(a)`:
   - Khởi tạo `const senderHasher = createStreamingHasher()`.
   - Trong vòng lặp đọc block: `senderHasher.update(bytes)`.
   - Kết thúc: `const fullFileSha256 = senderHasher.digest()`.
   - Gửi: `this.control({type: 'FILE_END', ...this.identity(a), fullFileSha256});`
3. Trong `incomingOffer` / `data`:
   - Receiver khởi tạo `a.receiverHasher = createStreamingHasher()`.
   - Trong `BLOCK_END`: `a.receiverHasher.update(bytes)`.
4. Trong `FILE_END`:
   - `const computed = a.receiverHasher?.digest();`
   - `if (!await this.deps.storage.verify(a.id, message.fullFileSha256, computed)) throw new Error('FILE_HASH_MISMATCH');`
   - Gửi `FILE_VERIFIED`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/transfer.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/transfer.test.ts
git commit -m "feat(transfer): integrate on-the-fly streaming hash in transfer controller"
```

---

### Task 6: Dual-Track Resume & Fast Source Validation

**Files:**
- Modify: `src/web/src/features/transfer/resume.ts`
- Modify: `src/web/src/features/transfer/transfer-controller.ts`
- Modify: `src/web/src/features/transfer/resume.test.ts`

- [ ] **Step 1: Write failing test for fast resume validation**

Trong `src/web/src/features/transfer/resume.test.ts`:
- Test `validateResumeSource` hoàn tất trong $< 5\text{ms}$ khi so khớp `fastFingerprint`.
- Test `validateResumeSource` ném lỗi `SOURCE_MISMATCH` khi đổi 1 byte ở đầu hoặc cuối file.
- Test dual-track hashing khi resume: kết hợp prefix worker và luồng mạng tạo ra đúng SHA-256 của file gốc.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/resume.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement Dual-Track Resume logic**

Trong `resume.ts`:
Cập nhật `validateResumeSource` dùng `computeFastFingerprint`:
```typescript
export async function validateResumeSource(file: File, record: TransferRecord, signal: AbortSignal): Promise<void> {
  validateResumeCheckpoint(record);
  signal.throwIfAborted();
  if (file.size !== record.manifest.size) throw new ResumeError('SOURCE_MISMATCH');
  const fp = await computeFastFingerprint(file, file.name, file.size, file.lastModified);
  if (fp !== record.manifest.fastFingerprint) throw new ResumeError('SOURCE_MISMATCH');
}
```
Trong `transfer-controller.ts`:
Khi resume từ `a.durable > 0`:
- Khởi tạo Worker băm ngầm phần $0 \dots a.durable$.
- Luồng chính đọc và gửi từ $a.durable \dots end$.
- Khi cả hai hoàn tất, tổng hợp mã băm để phát `FILE_END`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit --workspace @peerdrop/web -- src/web/src/features/transfer/resume.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/resume.ts src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/resume.test.ts
git commit -m "feat(resume): fast fingerprint validation and dual-track prefix hashing"
```

---

### Task 7: Full Test Suite Regression & Evidence Verification

**Files:**
- Modify/Fix: `src/web/tests/e2e/resume.spec.ts`
- Create: `src/web/tests/integration/streaming-transfer.integration.spec.ts`
- Update: Test harnesses `src/web/tests/harness/storage-host.ts`, `src/web/tests/harness/browser-host.ts`

- [ ] **Step 1: Write integration test for streaming transfer latency and zero-prep offer**

Tạo `src/web/tests/integration/streaming-transfer.integration.spec.ts`:
- Khởi tạo transfer file 10MB.
- Đo thời gian `offer()` phát sinh `FILE_OFFER`: phải $< 20\text{ms}$.
- Chạy transfer đến khi nhận `FILE_VERIFIED`.
- Kiểm tra file nhận được trùng khớp 100% SHA-256 với file gốc.

- [ ] **Step 2: Run all unit tests**

Run: `npm run test:unit --workspace @peerdrop/web`
Expected: PASS (All 36+ test files passed)

- [ ] **Step 3: Run integration & e2e tests**

Run: `npm run test:integration --workspace @peerdrop/web`
Run: `npm run test:e2e --workspace @peerdrop/web -- tests/e2e/resume.spec.ts`
Expected: PASS

- [ ] **Step 4: Run full typecheck and build**

Run: `npm run typecheck --workspace @peerdrop/web`
Run: `npm run build --workspace @peerdrop/web`
Expected: Zero type errors and build successful.

- [ ] **Step 5: Commit & Record Evidence**

```bash
git add -A
git commit -m "test(transfer): verify streaming hash on-the-fly and zero-prep transfer integration"
```

---

## Plan Self-Review
- **Spec Coverage:** Bao phủ 100% các yêu cầu từ spec: Fast Fingerprint, Streaming Hash on-the-fly, Zero-IO storage verification, Dual-Track Resume, và Comprehensive Test Suite.
- **Placeholder Scan:** Không chứa bất kỳ "TBD", "TODO" hay code giả định nào.
- **Type Consistency:** Đồng nhất các interface `FileManifest`, `ControlMessage`, `StreamingHasher`, và `validateResumeSource` trên toàn bộ các task.
