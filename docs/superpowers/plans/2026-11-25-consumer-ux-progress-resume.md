# PeerDrop Consumer UX/UI, Unified Progress & Two-Tier Resume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign PeerDrop's post-pairing UI into a state-driven consumer workspace with a single unified progress card, plain Vietnamese labels (`KB/MB/GB`), and a 2-tier synced resume flow (in-session zero-click auto-resume + post-reload 1-tap resume with Mobile/Safari support).

**Architecture:** Extract focused UI components (`TransferWorkspace`, `ActiveTransferCard`, `ResumeBanner`, `ResumeSourcePrompt`) orchestrated by phase (`idle`, `staged`, `incoming`, `active`, `resuming`, `done`) in `App.tsx`, replacing overlapping `BatchTransferPanel` + `TransferPanel` + `HistoryPanel` rendering. Back Tier-1 auto-resume with an in-memory `SessionFileCache` keyed by `sessionId`, and back Tier-2 post-reload awareness with a strictly validated `RESUME_AVAILABLE` DataChannel message plus `allowMobileFallback` support in `BatchController.resumeRecord()`.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph "App & Session State"
        APP["App.tsx"] --> SFC["session-file-cache.ts (RAM by sessionId)"]
        APP --> WS["TransferWorkspace.tsx"]
        BTS["batch-transfer-session.ts"] --> BC["batch-controller.ts"]
        BTS --> TC["transfer-controller.ts"]
        TC --> PT["protocol-types.ts (RESUME_AVAILABLE)"]
        BC --> BKV["batch-kv.ts"]
    end

    subgraph "TransferWorkspace Phases"
        WS -->|idle| RB["ResumeBanner.tsx"]
        WS -->|idle tabs| DZ["DropZone.tsx"]
        WS -->|idle tabs / toast| TS["TextShareCard.tsx"]
        WS -->|active / done| ATC["ActiveTransferCard.tsx"]
        WS -->|resuming sender| RSP["ResumeSourcePrompt.tsx"]
    end
```

**Tech Stack:** React 19, TypeScript 7 (`strict: true`), Vite 8, Vitest 5 (`node` env + `react-dom/server`), Playwright 1.65 (`chromium`, `chromium-mobile`), CSS custom properties (`--pd-*`).

**Spec Reference:** [2026-11-25-consumer-ux-progress-resume-design.md](file:///d:/Long/Repos/PeerDrop/docs/superpowers/specs/2026-11-25-consumer-ux-progress-resume-design.md)

---

### Task 1: Consumer Byte Formatting, Plain Stage Dictionary & Batch ETA

**Files:**
- Modify: [progress.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/progress.ts)
- Modify: [batch-ui-helpers.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-ui-helpers.ts)
- Test: [progress.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/progress.test.ts)
- Test: [batch-ui.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-ui.test.ts)

- [ ] **Step 1: Write the failing unit tests in `progress.test.ts` and `batch-ui.test.ts`**

Add tests for consumer `KB/MB/GB` units, `formatUserStageLabel`, `formatEtaText`, and `calculateBatchEtaSeconds`:

```ts
// Append to src/web/src/features/transfer/progress.test.ts
import {formatBytes,formatEtaText,formatProgress,formatUserStageLabel,ProgressPublisher,UiProgressCoalescer,type ProgressClock} from './progress';

it('formats_consumer_units_and_plain_stage_labels',()=>{
  expect(formatBytes(1024)).toBe('1 KB');
  expect(formatBytes(1048576)).toBe('1 MB');
  expect(formatBytes(1073741824)).toBe('1 GB');
  expect(formatUserStageLabel('preparing',true)).toBe('Đang chuẩn bị file...');
  expect(formatUserStageLabel('preparing',false)).toBe('Đang chuẩn bị nhận...');
  expect(formatUserStageLabel('verifying',true)).toBe('Đang hoàn tất phía người nhận...');
  expect(formatUserStageLabel('exporting',false)).toBe('Đang hoàn tất & lưu file...');
  expect(formatUserStageLabel('saved',true)).toBe('Đã gửi xong');
  expect(formatUserStageLabel('saved',false)).toBe('Đã lưu');
  expect(formatEtaText(65)).toBe('Còn khoảng 1 phút 5 giây');
  expect(formatEtaText(9)).toBe('Còn khoảng 9 giây');
  expect(formatEtaText(null)).toBe('—');
});
```

```ts
// Append to src/web/src/features/transfer/batch-ui.test.ts
import { calculateBatchProgress, calculateBatchEtaSeconds, getBatchStageLabel, getBatchItemLabel, formatFolderName } from './batch-ui-helpers';

  it('calculateBatchEtaSeconds computes overall batch ETA and handles zero/null speed', () => {
    expect(calculateBatchEtaSeconds(100, 1000, 100)).toBe(9);
    expect(calculateBatchEtaSeconds(1000, 1000, 100)).toBe(0);
    expect(calculateBatchEtaSeconds(100, 1000, 0)).toBeNull();
    expect(calculateBatchEtaSeconds(100, 1000, null)).toBeNull();
  });

  it('getBatchStageLabel uses plain consumer Vietnamese labels', () => {
    expect(getBatchStageLabel('authorizing', true)).toBe('Đang chuẩn bị file...');
    expect(getBatchStageLabel('awaiting-consent', true)).toBe('Đang chờ máy kia xác nhận...');
    expect(getBatchStageLabel('awaiting-consent', false)).toBe('Đang chờ chọn nơi lưu...');
    expect(getBatchStageLabel('done', true)).toBe('Đã gửi xong toàn bộ');
    expect(getBatchStageLabel('done', false)).toBe('Đã nhận xong toàn bộ');
  });
```

Also update the two old assertions in `batch-ui.test.ts` lines 15–19 (`getBatchStageLabel returns sender-specific and receiver-specific labels`) to match the new plain labels (`'Đã gửi xong toàn bộ'`, `'Đã nhận xong toàn bộ'`, `'Đang gửi'`, `'Đang nhận'`, `'Đang chuẩn bị file...'`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --dir src/web run test:unit src/features/transfer/progress.test.ts src/features/transfer/batch-ui.test.ts`
Expected: FAIL because `formatUserStageLabel`, `formatEtaText`, and `calculateBatchEtaSeconds` do not exist and `formatBytes(1024)` returns `'1 KiB'`.

- [ ] **Step 3: Implement formatting and helper updates in `progress.ts` and `batch-ui-helpers.ts`**

Update `src/web/src/features/transfer/progress.ts`:
```ts
import type {TransferProgress} from './protocol-types';
export interface ProgressView {receivedPercent:number;durablePercent:number;speedText:string;etaText:string;stageLabel:string;stale:boolean}
export interface ProgressClock {now():number;setTimeout(callback:()=>void,delay:number):unknown;clearTimeout(handle:unknown):void}
const labels:Record<TransferProgress['stage'],string>={idle:'Chưa chọn file',preparing:'Đang chuẩn bị và tính SHA-256','awaiting-consent':'Chờ đồng ý',transferring:'Đang truyền',recovering:'Đang kiểm tra dữ liệu để tiếp tục',paused:'Đã tạm dừng',verifying:'Đang xác minh toàn bộ file',verified:'Đã xác minh',exporting:'Đang xuất file','export-pending':'Chờ xác nhận đã lưu',saved:'Đã lưu',cancelled:'Đã dừng',failed:'Truyền file thất bại'};
const userSenderLabels:Record<TransferProgress['stage'],string>={
  idle:'Sẵn sàng',
  preparing:'Đang chuẩn bị file...',
  'awaiting-consent':'Đang chờ máy kia xác nhận...',
  transferring:'Đang gửi',
  recovering:'Đang kết nối lại...',
  paused:'Đang tạm dừng',
  verifying:'Đang hoàn tất phía người nhận...',
  verified:'Đang hoàn tất phía người nhận...',
  exporting:'Đang hoàn tất phía người nhận...',
  'export-pending':'Đang hoàn tất phía người nhận...',
  saved:'Đã gửi xong',
  cancelled:'Đã hủy',
  failed:'Gián đoạn'
};
const userReceiverLabels:Record<TransferProgress['stage'],string>={
  idle:'Sẵn sàng',
  preparing:'Đang chuẩn bị nhận...',
  'awaiting-consent':'Đang chờ chọn nơi lưu...',
  transferring:'Đang nhận',
  recovering:'Đang chuẩn bị tải tiếp...',
  paused:'Đang tạm dừng',
  verifying:'Đang hoàn tất & lưu file...',
  verified:'Đang hoàn tất & lưu file...',
  exporting:'Đang hoàn tất & lưu file...',
  'export-pending':'Đang hoàn tất & lưu file...',
  saved:'Đã lưu',
  cancelled:'Đã hủy',
  failed:'Gián đoạn'
};
export function formatUserStageLabel(stage:TransferProgress['stage'],isSend:boolean):string{
  return (isSend?userSenderLabels:userReceiverLabels)[stage]??stage;
}
export function formatEtaText(seconds:number|null):string{
  if(seconds===null||!Number.isFinite(seconds)||seconds<0)return '—';
  const rounded=Math.ceil(seconds);
  if(rounded<60)return `Còn khoảng ${rounded} giây`;
  const mins=Math.floor(rounded/60),rem=rounded%60;
  return rem>0?`Còn khoảng ${mins} phút ${rem} giây`:`Còn khoảng ${mins} phút`;
}
export function formatBytes(bytes:number){const units=['B','KB','MB','GB','TB','PB'];let value=Math.max(0,bytes),index=0;while(value>=1024&&index<units.length-1){value/=1024;index++;}return `${new Intl.NumberFormat('vi-VN',{maximumFractionDigits:1}).format(value)} ${units[index]}`;}
export function formatProgress(value:TransferProgress,now:number):ProgressView{
  const complete=['verifying','verified','exporting','export-pending','saved'].includes(value.stage);
  const percent=(bytes:number)=>value.totalBytes===0?(complete?100:0):Math.max(0,Math.min(100,bytes/value.totalBytes*100));
  const stale=value.stage==='paused'||value.stage==='recovering'||now-value.updatedAt>2000;
  const active=value.stage==='transferring'&&!stale;
  return {receivedPercent:percent(value.bytesReceived),durablePercent:percent(value.durableOffset),stageLabel:labels[value.stage],stale,
    speedText:active&&value.bytesPerSecond!==null&&Number.isFinite(value.bytesPerSecond)&&value.bytesPerSecond>0?`${formatBytes(value.bytesPerSecond)}/s`:'—',
    etaText:active&&value.etaSeconds!==null&&Number.isFinite(value.etaSeconds)&&value.etaSeconds>=0?`Khoảng ${Math.ceil(value.etaSeconds)} giây`:'—'};
}
```
(Keep `ThrottledProgress`, `ProgressPublisher`, `UiProgressCoalescer` unchanged at lines 15–28.)

Update `src/web/src/features/transfer/batch-ui-helpers.ts`:
```ts
const stagesReceiver: Record<BatchStage, string> = {
  authorizing: 'Đang chuẩn bị nhận...',
  'awaiting-consent': 'Đang chờ chọn nơi lưu...',
  'choosing-directory': 'Đang chọn nơi lưu...',
  transferring: 'Đang nhận',
  stopped: 'Đang tạm dừng',
  done: 'Đã nhận xong toàn bộ',
  cancelled: 'Đã hủy',
  rejected: 'Lượt truyền đã kết thúc'
};

const stagesSender: Record<BatchStage, string> = {
  ...stagesReceiver,
  authorizing: 'Đang chuẩn bị file...',
  'awaiting-consent': 'Đang chờ máy kia xác nhận...',
  'choosing-directory': 'Đang chờ máy kia xác nhận...',
  transferring: 'Đang gửi',
  done: 'Đã gửi xong toàn bộ'
};

const itemsReceiver: Record<string, string> = {
  queued: 'Đang chờ',
  transferring: 'Đang nhận',
  verified: 'Đang hoàn tất...',
  saving: 'Đang lưu...',
  saved: 'Đã lưu',
  failed: 'Gián đoạn'
};

const itemsSender: Record<string, string> = {
  ...itemsReceiver,
  transferring: 'Đang gửi',
  verified: 'Đã gửi',
  saving: 'Đã gửi',
  saved: 'Đã gửi'
};
```
And add `calculateBatchEtaSeconds`:
```ts
export function calculateBatchEtaSeconds(
  completedBytes: number,
  totalBytes: number,
  bytesPerSecond: number | null
): number | null {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return null;
  }
  const remaining = Math.max(0, totalBytes - completedBytes);
  return remaining / bytesPerSecond;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/progress.test.ts src/features/transfer/batch-ui.test.ts`
Expected: PASS (all tests in both files pass).

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/progress.ts src/web/src/features/transfer/batch-ui-helpers.ts src/web/src/features/transfer/progress.test.ts src/web/src/features/transfer/batch-ui.test.ts
git commit -m "feat(ui): standardize KB/MB/GB formatting, plain stage labels, and batch ETA"
```

---

### Task 2: Session RAM File Cache & Interrupted Transfer State

**Files:**
- Create: `src/web/src/features/transfer/session-file-cache.ts`
- Test: `src/web/src/features/transfer/session-file-cache.test.ts`

- [ ] **Step 1: Write the failing unit test in `session-file-cache.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { SessionFileCache } from './session-file-cache';

describe('SessionFileCache', () => {
  it('stores and retrieves files scoped by sessionId and clears on session change', () => {
    const cache = new SessionFileCache();
    const f1 = new File(['abc'], 'a.txt');
    const f2 = new File(['def'], 'b.txt');

    cache.rememberFiles('session-1', [{ transferId: 't1' }, { transferId: 't2' }], [f1, f2]);
    expect(cache.getFile('session-1', 't1')).toBe(f1);
    expect(cache.getFile('session-1', 't2')).toBe(f2);
    expect(cache.getFile('session-2', 't1')).toBeUndefined();

    // Remembering files for a new session automatically clears previous session RAM references
    cache.rememberFiles('session-2', [{ transferId: 't3' }], [f1]);
    expect(cache.getFile('session-1', 't1')).toBeUndefined();
    expect(cache.getFile('session-2', 't3')).toBe(f1);
  });

  it('tracks and consumes interruptedTransferId per session for Tier-1 auto-resume', () => {
    const cache = new SessionFileCache();
    cache.setInterrupted('session-1', 't-lost');
    expect(cache.consumeInterrupted('session-2')).toBeNull();
    expect(cache.consumeInterrupted('session-1')).toBe('t-lost');
    expect(cache.consumeInterrupted('session-1')).toBeNull();

    cache.setInterrupted('session-1', 't-lost-2');
    cache.clearSession('session-1');
    expect(cache.consumeInterrupted('session-1')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web run test:unit src/features/transfer/session-file-cache.test.ts`
Expected: FAIL with cannot find module `./session-file-cache`.

- [ ] **Step 3: Implement `SessionFileCache`**

Create `src/web/src/features/transfer/session-file-cache.ts`:
```ts
/**
 * Holds in-memory File references and interrupted transfer IDs for the active pairing session
 * so WebRTC reconnects within the same tab can auto-resume without re-picking files.
 */
export class SessionFileCache {
  private activeSessionId = '';
  private files = new Map<string, File>();
  private interruptedId: string | null = null;

  private ensureSession(sessionId: string): void {
    if (this.activeSessionId !== sessionId) {
      this.files.clear();
      this.interruptedId = null;
      this.activeSessionId = sessionId;
    }
  }

  rememberFiles(
    sessionId: string,
    entries: readonly { transferId: string }[],
    files: readonly File[]
  ): void {
    if (!sessionId) return;
    this.ensureSession(sessionId);
    for (let i = 0; i < entries.length && i < files.length; i++) {
      this.files.set(entries[i].transferId, files[i]);
    }
  }

  getFile(sessionId: string, transferId: string): File | undefined {
    if (!sessionId || this.activeSessionId !== sessionId) return undefined;
    return this.files.get(transferId);
  }

  setInterrupted(sessionId: string, transferId: string | null): void {
    if (!sessionId) return;
    this.ensureSession(sessionId);
    this.interruptedId = transferId;
  }

  consumeInterrupted(sessionId: string): string | null {
    if (!sessionId || this.activeSessionId !== sessionId) return null;
    const id = this.interruptedId;
    this.interruptedId = null;
    return id;
  }

  clearSession(sessionId?: string): void {
    if (!sessionId || this.activeSessionId === sessionId) {
      this.files.clear();
      this.interruptedId = null;
      this.activeSessionId = '';
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web run test:unit src/features/transfer/session-file-cache.test.ts`
Expected: PASS (2 passed).

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/session-file-cache.ts src/web/src/features/transfer/session-file-cache.test.ts
git commit -m "feat(resume): add SessionFileCache for in-session Tier-1 auto-resume"
```

---

### Task 3: `RESUME_AVAILABLE` Control Protocol Message & Controller Hook

**Files:**
- Modify: [protocol-types.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/protocol-types.ts)
- Modify: [transfer-controller.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/transfer-controller.ts)
- Test: [protocol.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/protocol.test.ts)
- Test: [resume.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/resume.test.ts)

- [ ] **Step 1: Write failing tests in `protocol.test.ts` and `resume.test.ts`**

Add to `src/web/src/features/transfer/protocol.test.ts`:
```ts
  it('validates_RESUME_AVAILABLE_bounds_and_fields',()=>{
    const valid={type:'RESUME_AVAILABLE' as const,epoch,files:[{transferId,name:'video.mp4',size:2048,durableOffset:1024}]};
    expect(parseControl(JSON.stringify(valid))).toEqual(valid);
    expect(()=>parseControl(JSON.stringify({type:'RESUME_AVAILABLE',epoch,files:[]}))).toThrow();
    expect(()=>parseControl(JSON.stringify({type:'RESUME_AVAILABLE',epoch,files:Array.from({length:17},()=>({transferId,name:'a',size:10,durableOffset:0}))}))).toThrow();
    expect(()=>parseControl(JSON.stringify({type:'RESUME_AVAILABLE',epoch,files:[{transferId,name:'a',size:10,durableOffset:11}]}))).toThrow();
    expect(()=>parseControl(JSON.stringify({type:'RESUME_AVAILABLE',epoch,files:[{transferId,name:'a',size:10,durableOffset:0,extra:1}]}))).toThrow();
  });
```

Add to `src/web/src/features/transfer/resume.test.ts` (importing `Channel` from `../../../tests/unit/transfer-fixture` and `createTransferController` from `./transfer-controller`):
```ts
it('delivers_RESUME_AVAILABLE_summary_over_ready_protocol_channel',async()=>{
  const a=new Channel(),b=new Channel();a.peer=b;b.peer=a;
  const f=fixture();
  const received:unknown[]=[];
  const sender=createTransferController({
    channel:a as unknown as RTCDataChannel,epoch,storage:f.source.api,
    authorization:{sessionId,localActorId:'850e8400-e29b-41d4-a716-446655440003',remoteActorId:'950e8400-e29b-41d4-a716-446655440004'},
    authorizeOffer:async transferId=>({permitId:'11111111-1111-4111-8111-111111111111',sessionId,senderId:'850e8400-e29b-41d4-a716-446655440003',receiverId:'950e8400-e29b-41d4-a716-446655440004',transferId,expiresAt:new Date(Date.now()+10000).toISOString()}),
    onOffer:()=>{},onProgress:()=>{}
  });
  const receiver=createTransferController({
    channel:b as unknown as RTCDataChannel,epoch,storage:f.target.api,
    authorization:{sessionId,localActorId:'950e8400-e29b-41d4-a716-446655440004',remoteActorId:'850e8400-e29b-41d4-a716-446655440003'},
    authorizeOffer:async transferId=>({permitId:'22222222-2222-4222-8222-222222222222',sessionId,senderId:'950e8400-e29b-41d4-a716-446655440004',receiverId:'850e8400-e29b-41d4-a716-446655440003',transferId,expiresAt:new Date(Date.now()+10000).toISOString()}),
    onOffer:()=>{},onProgress:()=>{},
    onResumeAvailable:files=>received.push(files)
  });
  try{
    await sender.waitForProtocol();
    sender.sendResumeAvailable([{transferId:id,name:'demo.mp4',size:2048,durableOffset:1024}]);
    await vi.waitFor(()=>expect(received).toHaveLength(1));
    expect(received[0]).toEqual([{transferId:id,name:'demo.mp4',size:2048,durableOffset:1024}]);
  }finally{
    sender.dispose();receiver.dispose();
  }
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --dir src/web run test:unit src/features/transfer/protocol.test.ts src/features/transfer/resume.test.ts`
Expected: FAIL with `PROTOCOL_UNSUPPORTED` on `RESUME_AVAILABLE` and `sendResumeAvailable is not a function`.

- [ ] **Step 3: Update `protocol-types.ts` and `transfer-controller.ts`**

In `src/web/src/features/transfer/protocol-types.ts`:
```diff
+export interface ResumeAvailableEntry {transferId:string;name:string;size:number;durableOffset:number}
 export type ControlMessage=
   |BatchMessage
   |TextMessage
   |{type:'HELLO'|'ACCEPT_PROTOCOL';epoch:string;protocolVersion:1|2;maxMessageBytes:number;integrityBlockSize:1048576}
+  |{type:'RESUME_AVAILABLE';epoch:string;files:ResumeAvailableEntry[]}
   |{type:'FILE_OFFER';epoch:string;manifest:FileManifest;permitId:string}
```
And in `parseControl`:
```ts
  }else if(value.type==='RESUME_AVAILABLE'){
    requireProtocol(Array.isArray(value.files)&&value.files.length>=1&&value.files.length<=16);
    for(const item of value.files){
      requireProtocol(isObject(item)&&isUuid(item.transferId)&&byteString(item.name,1024)&&isUint(item.size)&&isUint(item.durableOffset)&&item.durableOffset<=item.size);
      exactKeys(item,['transferId','name','size','durableOffset']);
    }
    keys.push('files');
  }else if(value.type==='FILE_OFFER'||value.type==='RESUME_OFFER'){
```

In `src/web/src/features/transfer/transfer-controller.ts`:
1. Import `ResumeAvailableEntry` from `./protocol-types`.
2. Add `onResumeAvailable?:(files:ResumeAvailableEntry[])=>void;` to `TransferDependencies`.
3. Add `sendResumeAvailable(files:ResumeAvailableEntry[]):void;` to `TransferController`.
4. Implement in `Controller`:
```ts
  sendResumeAvailable(files:ResumeAvailableEntry[]){
    if((!this.protocolReady&&!this.peerHelloAccepted)||files.length===0)return;
    this.control({type:'RESUME_AVAILABLE',epoch:this.deps.epoch,files:files.slice(0,16)});
  }
```
5. Handle in `handle(message:ControlMessage)` right after `if('textId' in message)`:
```ts
    if(message.type==='RESUME_AVAILABLE'){this.deps.onResumeAvailable?.(message.files);return;}
```

- [ ] **Step 4: Run tests and verify pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/protocol.test.ts src/features/transfer/resume.test.ts src/features/transfer/transfer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/protocol-types.ts src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/protocol.test.ts src/web/src/features/transfer/resume.test.ts
git commit -m "feat(protocol): add RESUME_AVAILABLE sync message and controller hook"
```

---

### Task 4: Unlock Mobile/Safari Resume & Batch Recovery in `BatchController` and `batch-transfer-session.ts`

**Files:**
- Modify: [batch-controller.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-controller.ts)
- Modify: [batch-transfer-session.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-transfer-session.ts)
- Test: [batch-controller.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/batch-controller.test.ts)

- [ ] **Step 1: Write failing unit tests in `batch-controller.test.ts`**

Append to `src/web/src/features/transfer/batch-controller.test.ts`:
```ts
it('resumeRecord_supports_mobile_fallback_without_directory_picker',async()=>{
  const f=fixture();
  f.deps.canChooseDirectory=()=>false;
  f.deps.allowMobileFallback=true;
  const requestResume=vi.fn(async()=>{});
  const save=vi.fn(async()=> 'mobile-resume.bin');
  const onResumeSaved=vi.fn();
  f.deps.onResumeSaved=onResumeSaved;
  f.deps.file={start:async()=>{},cancel:async()=>{},save,requestResume};
  const transferId=randomUUID();
  const record={
    schemaVersion:1,
    manifest:{protocolVersion:2,transferId,size:1024,fastFingerprint:'a'.repeat(64),integrityBlockSize:1048576,name:'mobile-resume.bin',mimeType:'',lastModified:1},
    checkpoint:{durableOffset:512,nextBlockIndex:1},
    stage:'paused',
    updatedAt:Date.now(),
    locator:`${transferId}.partial`
  } as TransferRecord;

  await f.controller.resumeRecord(record);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);

  f.controller.onFileProgress(progress(transferId,'verified'));
  await vi.waitFor(()=>expect(save).toHaveBeenCalledWith(transferId,undefined,expect.any(AbortSignal)));
  await vi.waitFor(()=>expect(onResumeSaved).toHaveBeenCalledWith(transferId));
  f.controller.dispose();
});

it('resumeRecord_rejects_when_mobile_fallback_disabled_and_no_picker',async()=>{
  const f=fixture();
  f.deps.canChooseDirectory=()=>false;
  f.deps.allowMobileFallback=false;
  f.deps.file={start:async()=>{},cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  const record={manifest:{transferId:randomUUID()}} as TransferRecord;
  await expect(f.controller.resumeRecord(record)).rejects.toThrow('DIRECTORY_PICKER_UNSUPPORTED');
  f.controller.dispose();
});

it('resumeQueue_sends_BATCH_CONTINUE_even_when_current_file_has_durableOffset',async()=>{
  const f=fixture(true);
  const start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await f.controller.offer([file(),file()]);
  const {batchId,entries}=f.controller.snapshot!;
  f.controller.onControl({type:'BATCH_ACCEPT',epoch,batchId});
  f.controller.onFileProgress({
    transferId:entries[0].transferId,stage:'failed',bytesQueued:512,bytesReceived:512,
    durableOffset:512,totalBytes:1024,bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
  });
  expect(f.controller.snapshot?.stage).toBe('stopped');
  await f.controller.resumeQueue();
  expect(f.send).toHaveBeenCalledWith({type:'BATCH_CONTINUE',epoch,batchId,index:0});
  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(start).toHaveBeenCalledTimes(1);
  f.controller.dispose();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web run test:unit src/features/transfer/batch-controller.test.ts`
Expected: FAIL with `DIRECTORY_PICKER_UNSUPPORTED`.

- [ ] **Step 3: Update `batch-controller.ts` and `batch-transfer-session.ts`**

In `src/web/src/features/transfer/batch-controller.ts`:
1. Update `BatchFilePort`:
```diff
 interface BatchFilePort {
   start:(file:File,transferId:string)=>Promise<void>;
   cancel:(transferId:string,keepPartial:boolean)=>Promise<void>;
-  save:(transferId:string,directory:FileSystemDirectoryHandle,signal:AbortSignal)=>Promise<string>;
+  save:(transferId:string,directory:FileSystemDirectoryHandle|undefined,signal:AbortSignal)=>Promise<string>;
   requestResume:(record:TransferRecord)=>Promise<void>;
 }
```
2. Update `this.resume` state type:
```diff
-  private resume?:{id:string;directory?:FileSystemDirectoryHandle;saving?:AbortController};
+  private resume?:{id:string;directory?:FileSystemDirectoryHandle;mobileFallback?:boolean;saving?:AbortController};
```
3. Update `onFileProgress`:
```diff
     const resume=this.resume;
-    if(resume?.id===progress.transferId&&resume.directory){
+    if(resume?.id===progress.transferId&&(resume.directory||resume.mobileFallback)){
       if(progress.stage==='verified'&&!resume.saving)void this.saveResumed(resume);
       else if(progress.stage==='failed'||progress.stage==='cancelled')this.resume=undefined;
       return;
     }
```
4. Update `resumeRecord(record:TransferRecord)`:
```ts
  async resumeRecord(record:TransferRecord){
    this.requireAuthority();
    if(this.closed||this.resume||!this.deps.file)throw new Error('BATCH_BUSY');
    const canPick=this.deps.canChooseDirectory();
    if(!canPick&&!this.deps.allowMobileFallback)throw new Error('DIRECTORY_PICKER_UNSUPPORTED');
    const batch=this.batch;
    const withinBatch=!!batch&&batch.view.direction==='receive'&&batch.view.stage==='stopped'
      &&batch.view.entries[batch.view.currentIndex]?.transferId===record.manifest.transferId;
    if(this.busy()&&!withinBatch)throw new Error('BATCH_BUSY');
    const resume:NonNullable<BatchController['resume']>={id:record.manifest.transferId};
    this.resume=resume;
    try{
      const directory=canPick?await this.deps.chooseDirectory():null;
      if(this.closed||this.resume!==resume||(canPick&&!directory)){if(this.resume===resume)this.resume=undefined;return;}
      this.requireAuthority();
      if(withinBatch){
        if(!this.current(batch,'stopped'))throw new Error('BATCH_BUSY');
        this.resume=undefined;
        if(directory){
          batch.directory=directory;
          batch.view.folderName=directory.name;
        }else{
          batch.view.folderName='Bộ nhớ thiết bị (OPFS)';
        }
        batch.view.stage='transferring';
        delete batch.view.reason;
        this.publish(batch);
      }else if(directory){
        resume.directory=directory;
      }else{
        resume.mobileFallback=true;
      }
      await this.deps.file.requestResume(record);
    }catch(error){
      if(this.resume===resume)this.resume=undefined;
      if(withinBatch&&this.current(batch,'transferring'))this.stop(batch,failureCode(error,'RESUME_FAILED'));
      throw error;
    }
  }
```
5. Update `saveResumed` and `resumeQueue` / `BATCH_CONTINUE` in `batch-controller.ts`:
```ts
  // In BatchDependencies:
  onContinueInterrupted?:(transferId:string)=>void;

  // In onControl for BATCH_CONTINUE:
    if(message.type==='BATCH_CONTINUE'){
      if(batch.view.direction==='send'&&batch.view.stage==='transferring'){
        this.startNext(batch);
      }
      if(batch.view.direction==='receive'&&batch.view.stage==='stopped'
        &&(message.index===undefined||message.index===batch.view.currentIndex)&&(batch.directory||this.deps.allowMobileFallback)&&this.deps.canAuthorize()){
        batch.holdQueue=false;
        batch.view.stage='transferring';
        delete batch.view.reason;
        this.publish(batch);
        const currentEntry=batch.view.entries[batch.view.currentIndex];
        if(currentEntry?.progress&&currentEntry.progress.durableOffset>0){
          this.deps.onContinueInterrupted?.(currentEntry.transferId);
        }
      }
    }

  // In resumeQueue():
  async resumeQueue(){
    const batch=this.batch;
    if(!batch||batch.view.direction!=='send'||batch.view.stage!=='stopped')return;
    this.requireAuthority();
    const index=batch.view.currentIndex,entry=batch.view.entries[index];
    if(!entry||entry.progress?.stage==='verified')return;
    this.deps.send({type:'BATCH_CONTINUE',epoch:this.deps.epoch,batchId:batch.view.batchId,index});
    batch.holdQueue=false;
    batch.view.stage='transferring';
    delete batch.view.reason;
    if(!entry.progress||entry.progress.durableOffset===0){
      entry.stage='queued';
      this.publish(batch);
      this.startNext(batch);
    }else{
      this.publish(batch);
    }
  }

  private async saveResumed(resume:NonNullable<BatchController['resume']>){
    if((!resume.directory&&!resume.mobileFallback)||!this.deps.file)return;
    const abort=new AbortController();
    resume.saving=abort;
    try{
      await this.deps.file.save(resume.id,resume.directory,abort.signal);
      if(!abort.signal.aborted)this.deps.onResumeSaved?.(resume.id);
    }
    catch(error){this.deps.onResumeSaveError?.(failureCode(error,'EXPORT_FAILED'));}
    finally{if(this.resume===resume)this.resume=undefined;}
  }
```
6. Update `src/web/src/features/transfer/batch-transfer-session.ts`:
```diff
 interface SessionDependencies {
   ...
   onResumeSaveError?:(code:string)=>void;
   onResumeSaved?:(transferId:string)=>void;
+  onResumeAvailable?:(files:ResumeAvailableEntry[])=>void;
+  onContinueInterrupted?:(transferId:string)=>void;
 }
```
In `createBatchTransferSession`:
```ts
    onState: snapshot => {
      if (snapshot.stage === 'transferring' && snapshot.currentIndex === 0) {
        void batchKvStore.saveBatchSession({
          batchId: snapshot.batchId,
          role: snapshot.direction === 'send' ? 'sender' : 'receiver',
          folderName: snapshot.folderName,
          completedIndices: snapshot.entries
            .map((e, idx) => (e.stage === 'saved' ? idx : -1))
            .filter(idx => idx >= 0),
          files: snapshot.entries.map((e, index) => ({
            index,
            transferId: e.transferId,
            name: e.name,
            size: e.size,
            status: e.stage === 'saved' ? 'saved' : e.stage === 'failed' ? 'failed' : e.stage === 'transferring' ? 'transferring' : 'pending'
          })),
          updatedAt: Date.now()
        }).catch(() => {});
      }
      deps.onBatchState?.(snapshot);
    },
    onContinueInterrupted: deps.onContinueInterrupted,
```
And in `file.save` + `createTransferController`:
```ts
      async save(id,directory,signal){
        const record=await deps.storage.get(id);
        if(!record)throw new Error('PARTIAL_FILE_MISSING');
        const outcome=await exportVerifiedFile(record,deps.storage,signal,directory?directoryDestination(directory):null);
        if(outcome.kind!=='saved'&&outcome.kind!=='download-started')throw new Error(outcome.kind==='failed'?outcome.code:'EXPORT_CANCELLED');
        const savedName=(await deps.storage.get(id))?.savedFileName??record.manifest.name;
        const currentBatch=batch.snapshot;
        if(currentBatch){
          void batchKvStore.markFileCompleted(currentBatch.batchId,currentBatch.currentIndex).catch(()=>{});
        }
        return savedName;
      }
```
Pass `onResumeAvailable: deps.onResumeAvailable` into `createTransferController`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/batch-controller.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/batch-transfer-session.ts src/web/src/features/transfer/batch-controller.test.ts
git commit -m "feat(resume): enable mobile fallback in resumeRecord and persist batch sessions"
```

---

### Task 5: Friendly Error Dictionary, `ResumeBanner.tsx` & 1-Tap `ResumeSourcePrompt.tsx`

**Files:**
- Create: `src/web/src/features/transfer/resume-errors.ts`
- Create: `src/web/src/features/transfer/ResumeBanner.tsx`
- Create: `src/web/src/features/transfer/ResumeSourcePrompt.tsx`
- Test: `src/web/src/features/transfer/resume-ui.test.ts`

- [ ] **Step 1: Write failing unit tests in `resume-ui.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { formatFriendlyError } from './resume-errors';
import { ResumeBanner } from './ResumeBanner';
import { ResumeSourcePrompt } from './ResumeSourcePrompt';
import type { TransferRecord } from '../storage/storage-types';

const sampleRecord: TransferRecord = {
  schemaVersion: 1,
  manifest: {
    protocolVersion: 2,
    transferId: '550e8400-e29b-41d4-a716-446655440000',
    size: 400 * 1024 * 1024,
    fastFingerprint: 'a'.repeat(64),
    integrityBlockSize: 1048576,
    name: 'video-du-lich.mp4',
    mimeType: 'video/mp4',
    lastModified: 1
  },
  checkpoint: { durableOffset: 180 * 1024 * 1024, nextBlockIndex: 180 },
  stage: 'paused',
  updatedAt: 1,
  locator: '550e8400-e29b-41d4-a716-446655440000.partial'
};

describe('Resume UI & friendly errors', () => {
  it('formats SOURCE_MISMATCH with exact file context', () => {
    const msg = formatFriendlyError('SOURCE_MISMATCH', {
      wrongFileName: 'ban-nhap.mp4',
      expectedName: 'video-du-lich.mp4',
      expectedSize: 400 * 1024 * 1024
    });
    expect(msg).toContain('ban-nhap.mp4');
    expect(msg).toContain('video-du-lich.mp4');
    expect(msg).toContain('400 MB');
  });

  it('ResumeBanner displays pre-pair guidance when unpaired and Continue button when paired', () => {
    const unpairedHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: false,
      canResume: false,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(unpairedHtml).toContain('video-du-lich.mp4');
    expect(unpairedHtml).toContain('45%');
    expect(unpairedHtml).toContain('Hãy ghép đôi lại với máy gửi');
    expect(unpairedHtml).not.toContain('>Tiếp tục tải<');

    const pairedHtml = renderToString(React.createElement(ResumeBanner, {
      records: [sampleRecord],
      paired: true,
      canResume: true,
      busy: false,
      onResume: async () => {},
      onDiscard: async () => {}
    }));
    expect(pairedHtml).toContain('Tiếp tục tải');
  });

  it('ResumeSourcePrompt uses 1-tap file picker with no second confirm button', () => {
    const html = renderToString(React.createElement(ResumeSourcePrompt, {
      record: sampleRecord,
      disabled: false,
      error: '',
      onSelectAndResume: async () => {},
      onReject: () => {}
    }));
    expect(html).toContain('video-du-lich.mp4');
    expect(html).toContain('45%');
    expect(html).not.toContain('Kiểm tra nguồn và tiếp tục');
    expect(html).toContain('Chọn lại');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web run test:unit src/features/transfer/resume-ui.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `resume-errors.ts`, `ResumeBanner.tsx`, and `ResumeSourcePrompt.tsx`**

Create `src/web/src/features/transfer/resume-errors.ts`:
```ts
import { formatBytes } from './progress';

export interface ErrorContext {
  wrongFileName?: string;
  expectedName?: string;
  expectedSize?: number;
}

const staticMessages: Record<string, string> = {
  CONTROL_UNAVAILABLE: 'Kết nối điều phối tạm gián đoạn. File đang gửi vẫn có thể hoàn tất nếu 2 máy còn nối trực tiếp.',
  DIRECTORY_PICKER_UNSUPPORTED: 'Trình duyệt không hỗ trợ chọn thư mục ở địa chỉ này.',
  DIRECTORY_PERMISSION_DENIED: 'Trình duyệt chưa được cấp quyền lưu vào thư mục này. Hãy chọn lại thư mục khác.',
  EXPORT_PERMISSION_DENIED: 'Không thể ghi file vào thư mục đã chọn. Dữ liệu đã tải vẫn được giữ an toàn.',
  EXPORT_QUOTA_EXCEEDED: 'Thư mục lưu đã hết dung lượng trống. Dữ liệu đã tải vẫn được giữ an toàn.',
  PARTIAL_FILE_MISSING: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
  PARTIAL_NOT_FOUND: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
  STORAGE_LOCKED: 'Một tab khác đang giữ file này. Hãy đóng tab đó rồi thử lại.',
  BATCH_EXPIRED: 'Hết thời gian chờ xác nhận từ máy kia.',
  USER_REJECTED: 'Máy kia đã từ chối lượt gửi.',
  BATCH_BUSY: 'Đang có một lượt truyền khác chạy. Hãy chờ hoàn tất trước.',
  SIMULTANEOUS_OFFER: 'Đang xử lý lượt gửi từ thiết bị kia.',
  BATCH_FILE_LIMIT: 'Mỗi lượt chỉ gửi tối đa 1.024 file.',
  CONTROL_TOO_LARGE: 'Danh sách file quá lớn cho một lần gửi. Hãy chia thành nhiều lượt.',
  CHANNEL_CLOSED: 'Kết nối giữa hai thiết bị tạm thời bị ngắt. Phần dữ liệu đã truyền vẫn được giữ an toàn.',
  PEER_OFFLINE: 'Thiết bị kia đã ngắt kết nối hoặc ngoại tuyến.',
  FILE_INTERRUPTED: 'Quá trình truyền file bị gián đoạn. Phần đã tải được giữ lại để tiếp tục sau.',
  FILE_START_FAILED: 'Không thể bắt đầu gửi file. Hãy kiểm tra kết nối giữa hai máy.',
  EXPORT_FAILED: 'Không thể lưu file vào thư mục đích.',
  RELAY_LIMIT_EXCEEDED: 'Tổng dung lượng vượt quá giới hạn 300 MB khi truyền qua mạng từ xa (máy chủ trung gian). Hãy nối cùng mạng Wi-Fi hoặc chia nhỏ file.',
  RELAY_NOT_ALLOWED: 'Không cho phép truyền qua máy chủ trung gian.',
  PERMIT_INVALID: 'Phiên cấp quyền không hợp lệ hoặc đồng hồ thiết bị bị lệch giờ.',
  PERMIT_MISSING: 'Thiếu xác thực từ máy chủ. Hãy thử lại.',
  BATCH_OFFER_FAILED: 'Không thể gửi yêu cầu truyền file. Hãy kiểm tra kết nối.',
  BATCH_FAILED: 'Quá trình truyền gặp sự cố. Hãy thử lại.',
  PEER_UNAVAILABLE: 'Thiết bị kia không phản hồi. Hãy kiểm tra kết nối.',
  PROTOCOL_UNSUPPORTED: 'Hai máy đang dùng phiên bản khác nhau. Hãy tải lại trang trên cả hai thiết bị.'
};

export function formatFriendlyError(code: string, ctx?: ErrorContext): string {
  if (code === 'SOURCE_MISMATCH') {
    if (ctx?.wrongFileName && ctx?.expectedName && ctx.expectedSize !== undefined) {
      return `File vừa chọn không khớp với bản gốc. Bạn vừa chọn "${ctx.wrongFileName}", nhưng máy kia cần "${ctx.expectedName}" (${formatBytes(ctx.expectedSize)}).`;
    }
    return 'File vừa chọn không khớp với bản gốc. Hãy chọn lại đúng file ban đầu.';
  }
  return staticMessages[code] ?? 'Không thể hoàn tất thao tác. Hãy kiểm tra kết nối hoặc dung lượng máy rồi thử lại.';
}
```

Create `src/web/src/features/transfer/ResumeBanner.tsx`:
```tsx
import type { TransferRecord } from '../storage/storage-types';
import type { ResumeAvailableEntry } from './protocol-types';
import { formatBytes } from './progress';
import { formatFriendlyError } from './resume-errors';

interface Props {
  records: TransferRecord[];
  remoteFiles?: ResumeAvailableEntry[];
  paired: boolean;
  canResume: boolean;
  busy: boolean;
  error?: string;
  onResume: (record: TransferRecord) => Promise<void>;
  onDiscard: (transferId: string) => Promise<void>;
  onDismissError?: () => void;
}

export function ResumeBanner({
  records,
  remoteFiles = [],
  paired,
  canResume,
  busy,
  error,
  onResume,
  onDiscard,
  onDismissError
}: Props) {
  if (records.length === 0 && remoteFiles.length === 0 && !error) return null;

  return (
    <div className="resume-banner-stack" data-testid="resume-banner-region">
      {records.map(record => {
        const pct = record.manifest.size > 0
          ? Math.min(99, Math.round((record.checkpoint.durableOffset / record.manifest.size) * 100))
          : 0;
        return (
          <div
            key={record.manifest.transferId}
            className="resume-banner"
            data-testid="resume-record"
            data-transfer-id={record.manifest.transferId}
            data-durable={record.checkpoint.durableOffset}
          >
            <div className="resume-banner-info">
              <span className="resume-banner-badge">⏳ File tải dở từ lần trước</span>
              <strong className="filename">{record.manifest.name}</strong>
              <p className="resume-banner-meta">
                Đã nhận {pct}% ({formatBytes(record.checkpoint.durableOffset)} / {formatBytes(record.manifest.size)})
              </p>
              {!paired && (
                <p className="resume-banner-hint">
                  👉 Hãy ghép đôi lại với máy gửi để tải tiếp phần còn lại.
                </p>
              )}
            </div>
            <div className="resume-banner-actions">
              {paired && (
                <button
                  type="button"
                  disabled={!canResume || busy}
                  onClick={() => void onResume(record)}
                >
                  Tiếp tục tải
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void onDiscard(record.manifest.transferId)}
              >
                Xóa
              </button>
            </div>
          </div>
        );
      })}

      {paired && records.length === 0 && remoteFiles.length > 0 && (
        <div className="resume-banner resume-banner-info-only" data-testid="remote-resume-hint">
          <div className="resume-banner-info">
            <span className="resume-banner-badge">ℹ️ Máy kia đang có {remoteFiles.length} file tải dở</span>
            {remoteFiles.slice(0, 2).map(file => {
              const pct = file.size > 0 ? Math.min(99, Math.round((file.durableOffset / file.size) * 100)) : 0;
              return (
                <p key={file.transferId} className="resume-banner-meta">
                  <strong className="filename">{file.name}</strong> · Đã nhận {pct}% — Chờ máy kia bấm Tiếp tục
                </p>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="error resume-banner-error" data-error-code={error}>
          <span>{formatFriendlyError(error)}</span>
          {onDismissError && (
            <button type="button" className="secondary" onClick={onDismissError}>
              Đã hiểu
            </button>
          )}
        </div>
      )}
    </div>
  );
}
```

Create `src/web/src/features/transfer/ResumeSourcePrompt.tsx`:
```tsx
import { useState, type DragEvent } from 'react';
import type { TransferRecord } from '../storage/storage-types';
import { formatBytes } from './progress';
import { formatFriendlyError } from './resume-errors';

interface Props {
  record: TransferRecord;
  disabled: boolean;
  error: string;
  wrongFileName?: string;
  onSelectAndResume: (file: File) => Promise<void>;
  onReject: () => void;
}

export function ResumeSourcePrompt({
  record,
  disabled,
  error,
  wrongFileName,
  onSelectAndResume,
  onReject
}: Props) {
  const [dragging, setDragging] = useState(false);
  const pct = record.manifest.size > 0
    ? Math.min(99, Math.round((record.checkpoint.durableOffset / record.manifest.size) * 100))
    : 0;
  const remainingPct = Math.max(1, 100 - pct);

  const handlePicked = (file: File | undefined | null) => {
    if (!file || disabled) return;
    void onSelectAndResume(file);
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    handlePicked(e.dataTransfer.files?.[0]);
  };

  return (
    <section className="card resume-source-card" data-testid="resume-source-request" aria-label="Chọn lại file để gửi tiếp">
      <div className="resume-source-header">
        <span className="resume-source-eyebrow">🔁 Chọn lại file để gửi tiếp</span>
        <h2 className="filename">{record.manifest.name} ({formatBytes(record.manifest.size)})</h2>
        <p className="resume-source-desc">
          Máy kia đã nhận được <strong>{pct}%</strong> từ lần trước. Bạn chỉ cần chọn lại đúng file này — hệ thống sẽ tự kiểm tra và gửi tiếp <strong>{remainingPct}% còn lại</strong> ngay.
        </p>
      </div>

      {error && (
        <p role="alert" className="error" data-error-code={error}>
          {formatFriendlyError(error, {
            wrongFileName,
            expectedName: record.manifest.name,
            expectedSize: record.manifest.size
          })}
        </p>
      )}

      <label
        className={`resume-drop-picker ${dragging ? 'dropzone-active' : ''} ${disabled ? 'dropzone-disabled' : ''}`}
        onDragOver={e => { e.preventDefault(); if (!disabled) setDragging(true); }}
        onDragLeave={e => { e.preventDefault(); setDragging(false); }}
        onDrop={handleDrop}
      >
        <span className="resume-drop-title">📂 Bấm để chọn lại &ldquo;{record.manifest.name}&rdquo;</span>
        <span className="resume-drop-sub">Hoặc kéo thả file vào đây · Tự động gửi tiếp ngay sau khi chọn</span>
        <input
          type="file"
          aria-label="Chọn lại file để gửi tiếp"
          disabled={disabled}
          onClick={e => { e.currentTarget.value = ''; }}
          onChange={e => {
            const picked = e.currentTarget.files?.[0];
            handlePicked(picked);
          }}
        />
      </label>

      <div className="actions resume-source-actions">
        <button type="button" className="secondary" onClick={onReject}>
          Không tiếp tục
        </button>
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/resume-ui.test.ts`
Expected: PASS (3 passed).

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/resume-errors.ts src/web/src/features/transfer/ResumeBanner.tsx src/web/src/features/transfer/ResumeSourcePrompt.tsx src/web/src/features/transfer/resume-ui.test.ts
git commit -m "feat(resume): add ResumeBanner, 1-tap ResumeSourcePrompt, and friendly errors"
```

---

### Task 6: Unified `ActiveTransferCard.tsx` (1 Progress Bar + Inline Cancel Confirm + Collapsible Batch List)

**Files:**
- Create: `src/web/src/features/transfer/ActiveTransferCard.tsx`
- Test: `src/web/src/features/transfer/active-transfer-card.test.ts`

- [ ] **Step 1: Write failing unit tests in `active-transfer-card.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { ActiveTransferCard } from './ActiveTransferCard';
import type { BatchSnapshot } from './batch-types';
import type { TransferProgress } from './protocol-types';

const singleProgress: TransferProgress = {
  transferId: 't1',
  stage: 'transferring',
  bytesQueued: 524288,
  bytesReceived: 524288,
  durableOffset: 524288,
  totalBytes: 1048576,
  bytesPerSecond: 262144,
  etaSeconds: 2,
  updatedAt: Date.now()
};

describe('ActiveTransferCard', () => {
  it('renders exactly 1 progress element for a 1-file transfer with KB/MB units and no batch list', () => {
    const html = renderToString(React.createElement(ActiveTransferCard, {
      snapshot: {
        batchId: 'b1',
        direction: 'send',
        stage: 'transferring',
        currentIndex: 0,
        entries: [{ transferId: 't1', name: 'video.mp4', size: 1048576, stage: 'transferring', progress: singleProgress }]
      },
      progress: singleProgress,
      direction: 'send',
      isPaused: false,
      onPause: () => {},
      onContinue: () => {},
      onCancel: async () => {}
    }));
    const progressMatches = html.match(/<progress\b/g) ?? [];
    expect(progressMatches).toHaveLength(1);
    expect(html).toContain('video.mp4');
    expect(html).toContain('512 KB / 1 MB');
    expect(html).not.toContain('auto-cleaned-badge');
    expect(html).not.toContain('mini-progress-bar');
  });

  it('renders exactly 1 overall progress element and collapses long multi-file lists', () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({
      transferId: `t${i}`,
      name: `file-${i + 1}.jpg`,
      size: 1048576,
      stage: (i === 0 ? 'saved' : i === 1 ? 'transferring' : 'queued') as 'saved' | 'transferring' | 'queued',
      progress: i === 1 ? singleProgress : undefined
    }));
    const snapshot: BatchSnapshot = {
      batchId: 'b2',
      direction: 'receive',
      stage: 'transferring',
      currentIndex: 1,
      entries,
      folderName: 'Downloads'
    };
    const html = renderToString(React.createElement(ActiveTransferCard, {
      snapshot,
      progress: { ...singleProgress, transferId: 't1' },
      direction: 'receive',
      isPaused: false,
      onPause: () => {},
      onContinue: () => {},
      onCancel: async () => {}
    }));
    const progressMatches = html.match(/<progress\b/g) ?? [];
    expect(progressMatches).toHaveLength(1);
    expect(html).toContain('Xem tất cả 6 file');
    expect(html).not.toContain('file-6.jpg');
    expect(html).not.toContain('mini-progress-bar');
    expect(html).not.toContain('✓ Đã dọn dẹp');
  });

  it('renders plain consumer waiting state when receiver is waiting for sender to pick file on resume', () => {
    const html = renderToString(React.createElement(ActiveTransferCard, {
      snapshot: null,
      progress: { ...singleProgress, stage: 'awaiting-consent' },
      fileName: 'video.mp4',
      direction: 'receive',
      peerName: 'Laptop của Long',
      isPaused: false,
      onPause: () => {},
      onContinue: () => {},
      onCancel: async () => {}
    }));
    expect(html).toContain('Đang chờ Laptop của Long chọn lại file');
    expect(html).toContain('50%');
    expect(html).toContain('Hủy tải tiếp');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web run test:unit src/features/transfer/active-transfer-card.test.ts`
Expected: FAIL with missing module `./ActiveTransferCard`.

- [ ] **Step 3: Implement `ActiveTransferCard.tsx`**

Create `src/web/src/features/transfer/ActiveTransferCard.tsx`:
```tsx
import { useState } from 'react';
import type { BatchItem, BatchSnapshot } from './batch-types';
import type { TransferProgress } from './protocol-types';
import { calculateBatchEtaSeconds, calculateBatchProgress, formatFolderName, getBatchItemLabel, getBatchStageLabel } from './batch-ui-helpers';
import { formatBytes, formatEtaText, formatUserStageLabel } from './progress';
import { formatFriendlyError } from './resume-errors';
import { canPreviewMedia } from '../storage/media-preview';

interface Props {
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  fileName?: string;
  direction?: 'send' | 'receive';
  peerName?: string;
  isPaused: boolean;
  canOffer?: boolean;
  dataOpen?: boolean;
  canChooseDirectory?: boolean;
  autoResumedNotice?: string | null;
  errorCode?: string;
  onPause: () => void;
  onContinue: () => void;
  onCancel: (keepPartial: boolean) => Promise<void>;
  onPreview?: (entry: BatchItem) => void;
  onOpenFolder?: () => void;
  onRetrySave?: () => void;
  onResumeQueue?: () => void;
  onStartNew?: () => void;
}

const COLLAPSE_THRESHOLD = 4;

function visibleSlice(entries: BatchItem[], currentIndex: number, expanded: boolean): BatchItem[] {
  if (expanded || entries.length <= COLLAPSE_THRESHOLD) return entries;
  const start = Math.max(0, Math.min(currentIndex - 1, entries.length - COLLAPSE_THRESHOLD));
  return entries.slice(start, start + COLLAPSE_THRESHOLD);
}

export function ActiveTransferCard({
  snapshot,
  progress,
  fileName,
  direction,
  peerName,
  isPaused,
  canOffer = true,
  dataOpen = true,
  canChooseDirectory = false,
  autoResumedNotice,
  errorCode,
  onPause,
  onContinue,
  onCancel,
  onPreview,
  onOpenFolder,
  onRetrySave,
  onResumeQueue,
  onStartNew
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);

  const isBatch = !!snapshot && snapshot.entries.length > 1;
  const effectiveDirection = snapshot?.direction ?? direction ?? 'receive';
  const isSend = effectiveDirection === 'send';
  const isDone = snapshot?.stage === 'done' || (!snapshot && (progress?.stage === 'saved' || progress?.stage === 'verified'));
  const isStopped = snapshot?.stage === 'stopped' || progress?.stage === 'failed';
  const isCancelled = snapshot?.stage === 'cancelled' || snapshot?.stage === 'rejected' || progress?.stage === 'cancelled';

  // Calculate unified totals and percentages
  const batchCalc = snapshot ? calculateBatchProgress(snapshot) : null;
  const totalBytes = batchCalc ? batchCalc.totalBytes : (progress?.totalBytes ?? 0);
  const completedBytes = batchCalc ? batchCalc.completedBytes : (progress?.bytesReceived ?? 0);
  const percent = batchCalc
    ? batchCalc.percent
    : (totalBytes > 0 ? Math.min(100, Math.round((completedBytes / totalBytes) * 100)) : (isDone ? 100 : 0));

  const effectiveStage = progress?.stage ?? (snapshot?.stage === 'done' ? 'saved' : 'transferring');
  const waitingForSenderResume = !snapshot && !isSend && progress?.stage === 'awaiting-consent';
  const activeStage = effectiveStage === 'transferring' && !isPaused;
  const speedBps = activeStage ? (progress?.bytesPerSecond ?? null) : null;
  const etaSec = isBatch
    ? calculateBatchEtaSeconds(completedBytes, totalBytes, speedBps)
    : (activeStage ? (progress?.etaSeconds ?? null) : null);

  const doneCount = snapshot ? snapshot.entries.filter(e => e.stage === 'saved').length : (isDone ? 1 : 0);
  const totalCount = snapshot ? snapshot.entries.length : 1;
  const singleEntry = snapshot?.entries.length === 1 ? snapshot.entries[0] : undefined;
  const primaryTitle = isBatch
    ? `${formatBytes(completedBytes)} / ${formatBytes(totalBytes)}`
    : (singleEntry?.name ?? fileName ?? 'Tệp đang truyền');

  const statusHeadline = waitingForSenderResume
    ? `⏳ Đang chờ ${peerName || 'thiết bị gửi'} chọn lại file...`
    : snapshot && (isDone || isStopped || isCancelled || snapshot.stage !== 'transferring')
      ? getBatchStageLabel(snapshot.stage, isSend)
      : isBatch
        ? `${isSend ? '⬆ Đang gửi' : '⬇ Đang nhận'} · ${doneCount} / ${totalCount} file`
        : `${isSend ? '⬆' : '⬇'} ${formatUserStageLabel(effectiveStage, isSend)}`;

  const currentItem = snapshot?.entries[snapshot.currentIndex];
  const receiverRetry = !isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage === 'verified';
  const senderResumeQueue = isSend && snapshot?.stage === 'stopped' && currentItem?.progress?.stage !== 'verified';
  const canPauseOrResume = !isDone && !isCancelled && !isStopped && !waitingForSenderResume
    && ['transferring', 'paused'].includes(effectiveStage);
  const canCancel = !isDone && !isCancelled && !isStopped && effectiveStage !== 'exporting';
  const hasProgress = completedBytes > 0 || (progress?.durableOffset ?? 0) > 0;

  const displayedEntries = snapshot && isBatch ? visibleSlice(snapshot.entries, snapshot.currentIndex, expanded) : [];
  const finalCode = errorCode || snapshot?.reason;

  const handleCancelClick = () => {
    if (!hasProgress || waitingForSenderResume) {
      void onCancel(false);
      return;
    }
    setCancelConfirm(true);
  };

  return (
    <section className="card active-transfer-card" data-testid="active-transfer-card" data-stage={snapshot?.stage ?? effectiveStage}>
      {autoResumedNotice && (
        <div className="auto-resumed-banner" role="status">
          ✓ {autoResumedNotice}
        </div>
      )}

      <div
        className="transfer-card-header"
        data-testid="transfer-counters"
        data-queued={progress?.bytesQueued ?? 0}
        data-received={progress?.bytesReceived ?? completedBytes}
        data-durable={progress?.durableOffset ?? 0}
        data-total={progress?.totalBytes ?? totalBytes}
      >
        <div className="transfer-card-titles">
          <span
            className={`transfer-headline stage-${isDone ? 'done' : isPaused || isStopped ? 'warn' : 'active'}`}
            data-testid={snapshot ? 'batch-stage' : 'transfer-stage'}
            data-stage={snapshot ? snapshot.stage : effectiveStage}
          >
            {statusHeadline}
          </span>
          <h2 className="filename transfer-primary-title" data-testid={isBatch ? 'batch-progress' : 'active-file-name'}>
            {isBatch && isDone
              ? `${doneCount}/${totalCount} ${isSend ? 'file đã gửi' : 'file đã nhận'} · ${formatBytes(totalBytes)}`
              : primaryTitle}
          </h2>
          {!isBatch && (
            <p className="transfer-sub-meta">
              {formatBytes(completedBytes)} / {formatBytes(totalBytes)}
              {snapshot?.folderName && !isSend ? ` · Lưu tại ${formatFolderName(snapshot.folderName)}` : ''}
            </p>
          )}
          {isBatch && snapshot?.folderName && !isSend && (
            <p className="transfer-sub-meta">Lưu tại: {formatFolderName(snapshot.folderName)}</p>
          )}
        </div>
        <div className="transfer-percent-badge" aria-hidden="true">
          {percent}%
        </div>
      </div>

      {/* Single unified progress bar */}
      <progress
        className={`unified-progress-bar ${isDone ? 'bar-done' : isPaused || isStopped ? 'bar-paused' : ''}`}
        data-testid="batch-overall-progress"
        aria-label={isSend ? 'Tiến trình gửi' : 'Tiến trình nhận'}
        value={percent}
        max={100}
      />

      {/* Live rate / plain status */}
      <div className="transfer-rate-row">
        <span>
          {waitingForSenderResume
            ? `Đã giữ an toàn ${formatBytes(completedBytes)}. Tự động tải tiếp ngay khi máy kia chọn lại file.`
            : speedBps !== null && speedBps > 0
              ? `⚡ ${formatBytes(speedBps)}/s`
              : isPaused
                ? 'Tốc độ: —'
                : formatUserStageLabel(effectiveStage, isSend)}
        </span>
        {!waitingForSenderResume && (
          <span data-testid="eta">
            {activeStage ? formatEtaText(etaSec) : isPaused ? 'Đang tạm dừng' : ''}
          </span>
        )}
      </div>

      {/* Multi-file compact list (NO nested mini progress bars, NO auto-cleaned badge) */}
      {isBatch && snapshot && (
        <>
          <ul className="compact-batch-list">
            {displayedEntries.map(entry => {
              const isCurrent = entry.stage === 'transferring';
              const entryPct = entry.progress && entry.size > 0
                ? Math.min(99, Math.round((entry.progress.bytesReceived / entry.size) * 100))
                : 0;
              const icon = entry.stage === 'saved' ? '✅'
                : entry.stage === 'failed' ? '⚠️'
                : entry.stage === 'saving' || entry.stage === 'verified' ? '💾'
                : isCurrent ? '🔵' : '⚪';
              return (
                <li key={entry.transferId} className={isCurrent ? 'item-current' : undefined}>
                  <div className="compact-item-left">
                    <span aria-hidden="true">{icon}</span>
                    <span className="filename" data-testid={!isSend ? 'incoming-name' : undefined}>{entry.name}</span>
                    <small>{formatBytes(entry.size)}</small>
                  </div>
                  <div className="compact-item-right">
                    <span className={`batch-item-state item-stage-${entry.stage}`}>
                      {isCurrent ? `${entryPct}%` : getBatchItemLabel(entry.stage, isSend)}
                    </span>
                    {entry.stage === 'saved' && onPreview && canPreviewMedia('', entry.name) && (
                      <button
                        type="button"
                        className="secondary preview-btn"
                        data-testid="preview-button"
                        onClick={() => onPreview(entry)}
                      >
                        👁 Xem
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {snapshot.entries.length > COLLAPSE_THRESHOLD && (
            <button
              type="button"
              className="text-link-btn"
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded ? 'Thu gọn danh sách ▴' : `Xem tất cả ${snapshot.entries.length} file ▾`}
            </button>
          )}
        </>
      )}

      {/* Single-file preview when done */}
      {!isBatch && isDone && singleEntry?.stage === 'saved' && onPreview && canPreviewMedia('', singleEntry.name) && (
        <div className="actions">
          <button
            type="button"
            className="secondary preview-btn"
            data-testid="preview-button"
            onClick={() => onPreview(singleEntry)}
          >
            👁 Xem trước
          </button>
        </div>
      )}

      {/* Inline smart cancel confirmation */}
      {cancelConfirm ? (
        <div className="cancel-confirm-box" role="group" aria-label="Xác nhận hủy">
          <p className="cancel-confirm-title">Dừng truyền giữa chừng?</p>
          <p className="cancel-confirm-desc">
            Đã truyền được {percent}%. Bạn có muốn giữ phần đã nhận để tải tiếp lần sau không?
          </p>
          <div className="actions">
            <button type="button" onClick={() => { setCancelConfirm(false); void onCancel(true); }}>
              Dừng &amp; giữ phần tải dở
            </button>
            <button type="button" className="secondary danger-btn" onClick={() => { setCancelConfirm(false); void onCancel(false); }}>
              Hủy và xóa hẳn
            </button>
            <button type="button" className="secondary" onClick={() => setCancelConfirm(false)}>
              Quay lại
            </button>
          </div>
        </div>
      ) : (
        <div className="actions transfer-card-actions">
          {canPauseOrResume && (
            <button
              type="button"
              className="secondary"
              disabled={effectiveStage === 'paused' && !dataOpen}
              onClick={effectiveStage === 'paused' ? onContinue : onPause}
            >
              {effectiveStage === 'paused' ? '▶ Tiếp tục' : '⏸ Tạm dừng'}
            </button>
          )}
          {canCancel && (
            <button type="button" className="secondary danger-btn" onClick={handleCancelClick}>
              {waitingForSenderResume ? 'Hủy tải tiếp' : 'Hủy'}
            </button>
          )}
          {receiverRetry && onRetrySave && (
            <button type="button" onClick={onRetrySave}>
              Chọn lại thư mục &amp; lưu
            </button>
          )}
          {senderResumeQueue && onResumeQueue && (
            <button type="button" disabled={!canOffer} onClick={onResumeQueue}>
              Tiếp tục lượt gửi
            </button>
          )}
          {isDone && !isSend && canChooseDirectory && snapshot?.folderName && onOpenFolder && (
            <button type="button" className="secondary" onClick={onOpenFolder}>
              📂 Mở thư mục lưu
            </button>
          )}
          {(isDone || isCancelled) && onStartNew && (
            <button type="button" onClick={onStartNew}>
              Gửi hoặc nhận lượt mới
            </button>
          )}
        </div>
      )}

      {finalCode && (
        <p className="error" role="alert" data-error-code={finalCode}>
          {formatFriendlyError(finalCode)}
        </p>
      )}
    </section>
  );
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/active-transfer-card.test.ts`
Expected: PASS (3 passed).

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/ActiveTransferCard.tsx src/web/src/features/transfer/active-transfer-card.test.ts
git commit -m "feat(ui): add unified ActiveTransferCard with single progress bar and inline cancel confirm"
```

---

### Task 7: `TransferWorkspace.tsx`, `TextShareCard.tsx` Compact Mode, `DropZone.tsx` Polish & `ConnectedPeerCard.tsx` Simplification

**Files:**
- Create: `src/web/src/features/transfer/TransferWorkspace.tsx`
- Modify: [TextShareCard.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/features/transfer/TextShareCard.tsx)
- Modify: [DropZone.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/features/dashboard/DropZone.tsx)
- Modify: [ConnectedPeerCard.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/features/dashboard/ConnectedPeerCard.tsx)
- Test: [dashboard.test.ts](file:///d:/Long/Repos/PeerDrop/src/web/src/features/dashboard/dashboard.test.ts)
- Test: `src/web/src/features/transfer/transfer-workspace.test.ts`

- [ ] **Step 1: Write failing tests in `transfer-workspace.test.ts` and update `dashboard.test.ts`**

Create `src/web/src/features/transfer/transfer-workspace.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { TransferWorkspace } from './TransferWorkspace';

describe('TransferWorkspace', () => {
  const baseProps = {
    paired: true,
    peerName: 'iPhone của Minh',
    canOffer: true,
    canSelect: true,
    dataOpen: true,
    canChooseDirectory: true,
    pendingFiles: [] as File[],
    onFilesSelected: () => {},
    onRemovePendingFile: () => {},
    onClearPendingFiles: () => {},
    onSendBatch: async () => {},
    onSendText: async () => {},
    lastReceivedText: 'OTP: 123456',
    snapshot: null,
    progress: null,
    resumeRequest: null,
    unfinishedRecords: [],
    remoteResumeFiles: [],
    isPaused: false,
    onAcceptBatch: async () => {},
    onRejectBatch: () => {},
    onPause: () => {},
    onContinue: () => {},
    onCancel: async () => {},
    onResumeRecord: async () => {},
    onDiscardRecord: async () => {},
    onSelectAndResume: async () => {},
    onRejectResume: () => {},
    resumeError: '',
    workspaceError: ''
  };

  it('shows file/text tabs and compact incoming text toast when idle', () => {
    const html = renderToString(React.createElement(TransferWorkspace, baseProps));
    expect(html).toContain('Gửi File');
    expect(html).toContain('Gửi Tin nhắn');
    expect(html).toContain('Chọn file gửi');
    expect(html).toContain('OTP: 123456');
    expect(html).toContain('copy-received-text-btn');
  });

  it('hides tabs and DropZone when receiving an incoming offer or actively transferring', () => {
    const incomingHtml = renderToString(React.createElement(TransferWorkspace, {
      ...baseProps,
      snapshot: {
        batchId: 'b1',
        direction: 'receive',
        stage: 'awaiting-consent',
        currentIndex: 0,
        entries: [{ transferId: 't1', name: 'anh.png', size: 2048, stage: 'queued' }]
      }
    }));
    expect(incomingHtml).toContain('anh.png');
    expect(incomingHtml).toContain('Chọn thư mục lưu &amp; Nhận');
    expect(incomingHtml).not.toContain('Chọn file gửi');
    expect(incomingHtml).not.toContain('Gửi Tin nhắn');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web run test:unit src/features/transfer/transfer-workspace.test.ts`
Expected: FAIL with missing module `./TransferWorkspace`.

- [ ] **Step 3: Update `TextShareCard.tsx`, `DropZone.tsx`, `ConnectedPeerCard.tsx`, `dashboard.test.ts`, and create `TransferWorkspace.tsx`**

1. Update `src/web/src/features/transfer/TextShareCard.tsx`:
```diff
 export interface TextShareCardProps {
   onSend: (text: string) => Promise<void>;
   lastReceivedText: string | null;
   ready: boolean;
+  mode?: 'tab' | 'toast';
 }
 
 export const TextShareCard: React.FC<TextShareCardProps> = ({
   onSend,
   lastReceivedText,
-  ready
+  ready,
+  mode = 'tab'
 }) => {
```
And right before `return (<div className="card text-share-card">`:
```tsx
  if (mode === 'toast') {
    if (lastReceivedText === null) return null;
    return (
      <div className="text-toast-bar" data-testid="received-text-container">
        <div className="text-toast-content">
          <span className="text-toast-badge">Tin mới</span>
          <span className="text-share-content">{lastReceivedText}</span>
        </div>
        <button
          type="button"
          className="secondary copy-btn"
          onClick={handleCopy}
          data-testid="copy-received-text-btn"
        >
          {copied ? 'Đã chép! ✓' : 'Sao chép'}
        </button>
      </div>
    );
  }
```

2. Update `src/web/src/features/dashboard/DropZone.tsx`:
```diff
 interface Props {
   canOffer: boolean;
   canSelect?: boolean;
   onFilesSelected: (files: FileList | null) => void;
   pendingFiles?: File[];
   onRemovePendingFile?: (index: number) => void;
+  onClearPendingFiles?: () => void;
   onSendBatch?: () => void;
   disabled?: boolean;
 }
```
Render the compact staged file view when `hasFiles` is true while keeping the `<input type="file" multiple aria-label="Chọn file gửi">` mounted and accessible in both states:
```tsx
  return (
    <div className="dropzone-container">
      <label
        className={`dropzone ${hasFiles ? 'dropzone-compact' : ''} ${isDragging ? 'dropzone-active' : ''} ${!canSelect || disabled ? 'dropzone-disabled' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {hasFiles ? (
          <span className="dropzone-compact-cta">+ Thêm hoặc kéo thả thêm file</span>
        ) : (
          <>
            <div className="dropzone-icon" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="17 8 12 3 7 8"/>
                <line x1="12" y1="3" x2="12" y2="15"/>
              </svg>
            </div>
            <p className="dropzone-prompt">
              <strong>Kéo thả file vào đây</strong> hoặc bấm để chọn file
            </p>
            <span className="dropzone-subtext">Gửi ảnh, video, tài liệu không giới hạn dung lượng</span>
          </>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-label="Chọn file gửi"
          disabled={!canSelect || disabled}
          onClick={e => { e.currentTarget.value = ''; }}
          onChange={handleChange}
        />
      </label>

      {hasFiles && (
        <div className="dropzone-pending-card">
          <div className="dropzone-pending-header">
            <h3>Đã chọn {pendingFiles.length} file</h3>
            <span className="dropzone-total-size">
              {formatBytes(pendingFiles.reduce((acc, f) => acc + f.size, 0))}
            </span>
          </div>
          <ul className="batch-entries">
            {pendingFiles.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <span className="filename">{file.name}</span>
                <small>{formatBytes(file.size)}</small>
                {onRemovePendingFile && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Xóa ${file.name}`}
                    onClick={() => onRemovePendingFile(index)}
                  >
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="dropzone-actions">
            {onClearPendingFiles && (
              <button type="button" className="secondary" onClick={onClearPendingFiles}>
                Xóa danh sách
              </button>
            )}
            <button
              type="button"
              data-testid="send-batch"
              disabled={isSendDisabled}
              onClick={onSendBatch}
            >
              {`Gửi ${pendingFiles.length} file ngay`}
            </button>
          </div>
        </div>
      )}

      {!hasFiles && (
        <div className="dropzone-actions">
          <button type="button" data-testid="send-batch" disabled={true}>
            Gửi file
          </button>
        </div>
      )}
    </div>
  );
```

3. Update `src/web/src/features/dashboard/ConnectedPeerCard.tsx` and `src/web/src/features/dashboard/dashboard.test.ts`:
```diff
 const stateText: Record<ConnectionState, string> = {
   idle: 'Đang chuẩn bị kết nối',
   negotiating: 'Đang kết nối',
-  connected: 'Đã kết nối',
+  connected: 'Sẵn sàng',
   recovering: 'Đang khôi phục kết nối',
   failed: 'Không thể kết nối trực tiếp. Hãy kiểm tra mạng rồi thử lại.',
   closed: 'Kết nối đã đóng'
 };
```
And in `ConnectedPeerCard`:
```diff
     : isConnected && isTransferring
-      ? 'Đang truyền file...'
+      ? 'Đang truyền dữ liệu'
       : stateText[connectionState];
```
And in `ConnectedPeerCard` route badge:
```diff
-                {routeType === 'LAN' ? 'Wi-Fi/LAN' : routeType === 'P2P' ? 'Internet P2P' : 'Máy chủ TURN (Tối đa 300MB)'}
+                {routeType === 'LAN' ? 'Wi-Fi cùng mạng' : routeType === 'P2P' ? 'Internet P2P' : 'Qua máy chủ trung gian (tối đa 300 MB)'}
```
Update `src/web/src/features/dashboard/dashboard.test.ts` line 17:
```diff
-  expect(html).toContain('Đã kết nối');
+  expect(html).toContain('Sẵn sàng');
```

4. Create `src/web/src/features/transfer/TransferWorkspace.tsx`:
```tsx
import { useState } from 'react';
import type { BatchItem, BatchSnapshot } from './batch-types';
import type { ResumeAvailableEntry, TransferProgress } from './protocol-types';
import type { TransferRecord } from '../storage/storage-types';
import { DropZone } from '../dashboard/DropZone';
import { TextShareCard } from './TextShareCard';
import { ActiveTransferCard } from './ActiveTransferCard';
import { ResumeBanner } from './ResumeBanner';
import { ResumeSourcePrompt } from './ResumeSourcePrompt';
import { formatBytes } from './progress';
import { formatFriendlyError } from './resume-errors';
import { isTransferActive } from './transfer-state';

export interface TransferWorkspaceProps {
  paired: boolean;
  peerName?: string;
  canOffer: boolean;
  canSelect: boolean;
  dataOpen: boolean;
  canChooseDirectory: boolean;
  pendingFiles: File[];
  onFilesSelected: (files: FileList | null) => void;
  onRemovePendingFile: (index: number) => void;
  onClearPendingFiles: () => void;
  onSendBatch: () => Promise<void>;
  onSendText: (text: string) => Promise<void>;
  lastReceivedText: string | null;
  snapshot: BatchSnapshot | null;
  progress: TransferProgress | null;
  fileName?: string;
  direction?: 'send' | 'receive';
  resumeRequest: TransferRecord | null;
  unfinishedRecords: TransferRecord[];
  remoteResumeFiles: ResumeAvailableEntry[];
  isPaused: boolean;
  autoResumedNotice?: string | null;
  onAcceptBatch: () => Promise<void>;
  onRejectBatch: () => void;
  onPause: () => void;
  onContinue: () => void;
  onCancel: (keepPartial: boolean) => Promise<void>;
  onPreview?: (entry: BatchItem) => void;
  onOpenFolder?: () => void;
  onRetrySave?: () => void;
  onResumeQueue?: () => void;
  onStartNew?: () => void;
  onResumeRecord: (record: TransferRecord) => Promise<void>;
  onDiscardRecord: (transferId: string) => Promise<void>;
  onSelectAndResume: (file: File) => Promise<void>;
  onRejectResume: () => void;
  resumeError: string;
  wrongFileName?: string;
  workspaceError: string;
  onDismissWorkspaceError?: () => void;
}

export function TransferWorkspace(props: TransferWorkspaceProps) {
  const [tab, setTab] = useState<'file' | 'text'>('file');
  const {
    paired,
    peerName,
    canOffer,
    canSelect,
    dataOpen,
    canChooseDirectory,
    pendingFiles,
    snapshot,
    progress,
    resumeRequest,
    unfinishedRecords,
    remoteResumeFiles
  } = props;

  const isResumingSender = !!resumeRequest && progress?.transferId === resumeRequest.manifest.transferId;
  const isIncomingOffer = !!snapshot && snapshot.direction === 'receive'
    && ['awaiting-consent', 'choosing-directory'].includes(snapshot.stage);
  const isActiveOrFinished = !!snapshot || isTransferActive(progress) || (!!progress && !isResumingSender && progress.stage !== 'idle');

  if (!paired) {
    return (
      <section className="transfer-workspace-unpaired" aria-label="Khôi phục file tải dở">
        <ResumeBanner
          records={unfinishedRecords}
          paired={false}
          canResume={false}
          busy={false}
          error={props.resumeError}
          onResume={props.onResumeRecord}
          onDiscard={props.onDiscardRecord}
          onDismissError={props.onDismissWorkspaceError}
        />
      </section>
    );
  }

  if (isResumingSender && resumeRequest) {
    return (
      <section className="transfer-workspace" aria-label="Lượt gửi file">
        <ResumeSourcePrompt
          record={resumeRequest}
          disabled={!canOffer || !dataOpen || progress?.stage !== 'awaiting-consent'}
          error={props.resumeError}
          wrongFileName={props.wrongFileName}
          onSelectAndResume={props.onSelectAndResume}
          onReject={props.onRejectResume}
        />
      </section>
    );
  }

  if (isIncomingOffer && snapshot) {
    const totalSize = snapshot.entries.reduce((acc, e) => acc + e.size, 0);
    return (
      <section className="card incoming-offer-card" data-testid="incoming-offer-card" aria-label="Lượt gửi file">
        <div className="incoming-offer-header">
          <span className="incoming-icon" aria-hidden="true">📥</span>
          <div>
            <h2>{peerName || 'Thiết bị kia'} muốn gửi {snapshot.entries.length} file</h2>
            <p className="incoming-meta">Tổng dung lượng: {formatBytes(totalSize)}</p>
          </div>
        </div>
        <ul className="incoming-preview-list">
          {snapshot.entries.slice(0, 3).map(entry => (
            <li key={entry.transferId}>
              <span className="filename" data-testid="incoming-name">{entry.name}</span>
              <small>{formatBytes(entry.size)}</small>
            </li>
          ))}
          {snapshot.entries.length > 3 && (
            <li className="incoming-more">+ {snapshot.entries.length - 3} file khác...</li>
          )}
        </ul>
        {!canChooseDirectory && totalSize > 524_288_000 && (
          <p className="notice warning-notice">
            ⚠️ Lượt này lớn hơn 500 MB trên trình duyệt không chọn thư mục trực tiếp. Hãy đảm bảo máy còn đủ bộ nhớ trống.
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            disabled={snapshot.stage === 'choosing-directory'}
            onClick={() => void props.onAcceptBatch()}
          >
            {canChooseDirectory ? 'Chọn thư mục lưu & Nhận' : 'Nhận và tải về máy'}
          </button>
          <button type="button" className="secondary" onClick={props.onRejectBatch}>
            Từ chối
          </button>
        </div>
      </section>
    );
  }

  if (isActiveOrFinished) {
    return (
      <section className="transfer-workspace" aria-label="Lượt gửi file">
        <ActiveTransferCard
          snapshot={snapshot}
          progress={progress}
          fileName={props.fileName}
          direction={props.direction}
          peerName={peerName}
          isPaused={props.isPaused}
          canOffer={canOffer}
          dataOpen={dataOpen}
          canChooseDirectory={canChooseDirectory}
          autoResumedNotice={props.autoResumedNotice}
          errorCode={props.workspaceError}
          onPause={props.onPause}
          onContinue={props.onContinue}
          onCancel={props.onCancel}
          onPreview={props.onPreview}
          onOpenFolder={props.onOpenFolder}
          onRetrySave={props.onRetrySave}
          onResumeQueue={props.onResumeQueue}
          onStartNew={props.onStartNew}
        />
      </section>
    );
  }

  return (
    <section className="transfer-workspace" aria-label="Lượt gửi file">
      <ResumeBanner
        records={unfinishedRecords}
        remoteFiles={remoteResumeFiles}
        paired={true}
        canResume={canOffer && dataOpen}
        busy={false}
        error={props.resumeError}
        onResume={props.onResumeRecord}
        onDiscard={props.onDiscardRecord}
      />

      <div className="workspace-tabs" role="tablist" aria-label="Chọn loại nội dung gửi">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'file'}
          className={`workspace-tab ${tab === 'file' ? 'is-active' : ''}`}
          onClick={() => setTab('file')}
        >
          📁 Gửi File
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'text'}
          className={`workspace-tab ${tab === 'text' ? 'is-active' : ''}`}
          onClick={() => setTab('text')}
        >
          💬 Gửi Tin nhắn
        </button>
      </div>

      {props.workspaceError && (
        <p role="alert" className="error" data-error-code={props.workspaceError}>
          {formatFriendlyError(props.workspaceError)}
        </p>
      )}

      {tab === 'file' ? (
        <div className="card workspace-panel">
          <DropZone
            canOffer={canOffer}
            canSelect={canSelect}
            onFilesSelected={props.onFilesSelected}
            pendingFiles={pendingFiles}
            onRemovePendingFile={props.onRemovePendingFile}
            onClearPendingFiles={props.onClearPendingFiles}
            onSendBatch={() => void props.onSendBatch()}
          />
          <TextShareCard
            mode="toast"
            onSend={props.onSendText}
            lastReceivedText={props.lastReceivedText}
            ready={canOffer && dataOpen}
          />
        </div>
      ) : (
        <TextShareCard
          mode="tab"
          onSend={props.onSendText}
          lastReceivedText={props.lastReceivedText}
          ready={canOffer && dataOpen}
        />
      )}
    </section>
  );
}
```

- [ ] **Step 4: Run unit tests to verify pass**

Run: `pnpm --dir src/web run test:unit src/features/transfer/transfer-workspace.test.ts src/features/dashboard/dashboard.test.ts src/features/transfer/text-share-card.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/src/features/transfer/TransferWorkspace.tsx src/web/src/features/transfer/TextShareCard.tsx src/web/src/features/dashboard/DropZone.tsx src/web/src/features/dashboard/ConnectedPeerCard.tsx src/web/src/features/dashboard/dashboard.test.ts src/web/src/features/transfer/transfer-workspace.test.ts
git commit -m "feat(ui): build state-driven TransferWorkspace and compact TextShare/DropZone/PeerCard"
```

---

### Task 8: Wire `App.tsx`, 2-Tier Auto-Resume & Styles (`app.css`, `theme.css`)

**Files:**
- Modify: [App.tsx](file:///d:/Long/Repos/PeerDrop/src/web/src/App.tsx)
- Modify: [app.css](file:///d:/Long/Repos/PeerDrop/src/web/src/app.css)
- Modify: [theme.css](file:///d:/Long/Repos/PeerDrop/src/web/src/styles/theme.css)
- Delete: `src/web/src/features/transfer/BatchTransferPanel.tsx`, `src/web/src/features/transfer/TransferPanel.tsx`, `src/web/src/features/storage/HistoryPanel.tsx`
- Test: `pnpm --dir src/web run typecheck` and `pnpm --dir src/web run build`

- [ ] **Step 1: Wire `SessionFileCache`, `RESUME_AVAILABLE`, `TransferWorkspace`, and footer `DiagnosticsPanel` in `App.tsx`**

Replace the transfer/history/text wiring in `src/web/src/App.tsx`:

```tsx
// New imports in src/web/src/App.tsx
import { TransferWorkspace } from './features/transfer/TransferWorkspace';
import { SessionFileCache } from './features/transfer/session-file-cache';
import { BATCH_MAX_FILES, type BatchItem } from './features/transfer/batch-types';
import type { ResumeAvailableEntry } from './features/transfer/protocol-types';
import { MediaPreviewModal } from './features/storage/MediaPreviewModal';
```

Inside `App()` state & refs:
```tsx
  const sessionFileCache = useRef(new SessionFileCache());
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [unfinishedRecords, setUnfinishedRecords] = useState<TransferRecord[]>([]);
  const [remoteResumeFiles, setRemoteResumeFiles] = useState<ResumeAvailableEntry[]>([]);
  const [autoResumedNotice, setAutoResumedNotice] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState('');
  const [wrongFileName, setWrongFileName] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<{ file: Blob | File; name: string; mimeType: string } | null>(null);

  const refreshUnfinished = useCallback(async (client: OpfsClient | null) => {
    if (!client) { setUnfinishedRecords([]); return; }
    try {
      const rows = await client.list();
      setUnfinishedRecords(rows.filter(r => !['verified', 'saved', 'export-pending'].includes(r.stage)));
    } catch {}
  }, []);

  useEffect(() => {
    void refreshUnfinished(historyStorage);
  }, [historyStorage, refreshUnfinished, pair?.session.sessionId, progress?.stage, batchSnapshot?.stage, lastSaved]);
```

Clear `sessionFileCache` when session closes or changes:
```tsx
  useEffect(() => {
    const sid = pair?.session.sessionId;
    if (!sid || pair.session.state !== 'paired') {
      sessionFileCache.current.clearSession();
      setPendingFiles([]);
      setRemoteResumeFiles([]);
      setAutoResumedNotice(null);
    }
  }, [pair?.session.sessionId, pair?.session.state]);
```

Inside `useEffect` for `transport` (creating `createBatchTransferSession`):
```tsx
        adapter = createBatchTransferSession({
          channel: transport.channel,
          epoch: transport.epoch,
          storage: client,
          maxMessageBytes: controller.current?.peerConnection?.sctp?.maxMessageSize ?? 0,
          identity: {
            sessionId,
            localActorId: transport.actorId,
            remoteActorId: owner ? transport.session.guestId! : transport.session.ownerId,
            role: owner ? 'owner' : 'guest'
          },
          canAuthorize,
          authorizeFile: id => services.signaling.authorizeFileOffer(sessionId, id),
          authorizeBatch: id => services.signaling.authorizeBatchOffer(sessionId, id),
          canChooseDirectory: canChooseReceiveDirectory,
          chooseDirectory: chooseReceiveDirectory,
          onBatchState: snapshot => {
            if (!active) return;
            setBatchSnapshot(snapshot);
            if (snapshot.direction === 'send' && snapshot.stage === 'transferring') {
              const files = snapshot.entries
                .map(e => adapter?.batch.getFile(e.transferId))
                .filter((f): f is File => !!f);
              if (files.length === snapshot.entries.length) {
                sessionFileCache.current.rememberFiles(sessionId, snapshot.entries, files);
              }
            }
            if (snapshot.direction === 'receive' && snapshot.stage === 'stopped') {
              const cur = snapshot.entries[snapshot.currentIndex];
              if (cur && (cur.progress?.durableOffset ?? 0) > 0) {
                sessionFileCache.current.setInterrupted(sessionId, cur.transferId);
              }
            }
          },
          onContinueInterrupted: transferId => {
            if (!active || !client || !adapter) return;
            void client.recover(transferId)
              .then(rec => adapter!.batch.resumeRecord(rec))
              .catch(err => { if (active) setResumeError(err instanceof Error ? err.message : 'RESUME_FAILED'); });
          },
          onResumeAvailable: files => {
            if (active) setRemoteResumeFiles(files);
          },
          onResumeOffer: record => {
            if (!active) return;
            const cached = sessionFileCache.current.getFile(sessionId, record.manifest.transferId);
            if (cached && engine) {
              const pct = record.manifest.size > 0
                ? Math.min(99, Math.round((record.checkpoint.durableOffset / record.manifest.size) * 100))
                : 0;
              setAutoResumedNotice(`Kết nối đã khôi phục — tự động tải tiếp từ ${pct}%`);
              void engine.resume(cached, record).catch(() => {
                if (active) setResumeRequest(record);
              });
            } else {
              setResumeError('');
              setWrongFileName(undefined);
              setResumeRequest(record);
            }
          },
          onProgress: value => ui.publish(value),
          getRoute: () => currentRoute.current,
          onTextMessage: msg => textCtrl.handleMessage(msg),
          onProtocolUnavailable: () => { if (active) setStorageError('PROTOCOL_UNSUPPORTED'); },
          onResumeSaveError: code => { if (active) setResumeError(code); },
          onResumeSaved: id => { if (active) setLastSaved(id); }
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
            if (!active || !client) return;
            const interruptedId = sessionFileCache.current.consumeInterrupted(sessionId);
            if (interruptedId) {
              const recovered = await client.recover(interruptedId).catch(() => null);
              if (recovered && active) {
                await adapter!.batch.resumeRecord(recovered).catch(() => {});
                return;
              }
            }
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
          } catch {}
        })();
```

Replace the JSX below `ConnectedPeerCard` in `App.tsx`:
```tsx
      <TransferWorkspace
        paired={pair?.session.state === 'paired'}
        peerName={peerLabel}
        canOffer={!!authorizedTransport && !!dataOpen && !fileActive}
        canSelect={!!batch && !batchWorking}
        dataOpen={!!dataOpen}
        canChooseDirectory={canChooseReceiveDirectory()}
        pendingFiles={pendingFiles}
        onFilesSelected={selection => {
          if (!selection) return;
          const added = Array.from(selection);
          if (pendingFiles.length + added.length > BATCH_MAX_FILES) {
            setStorageError('BATCH_FILE_LIMIT');
            return;
          }
          setStorageError('');
          setPendingFiles(curr => [...curr, ...added]);
        }}
        onRemovePendingFile={index => setPendingFiles(curr => curr.filter((_, i) => i !== index))}
        onClearPendingFiles={() => setPendingFiles([])}
        onSendBatch={async () => {
          if (!batch || pendingFiles.length === 0) return;
          setStorageError('');
          const filesToSend = pendingFiles;
          setPendingFiles([]);
          try {
            await batch.offer(filesToSend);
            if (batch.snapshot && pair?.session.sessionId) {
              sessionFileCache.current.rememberFiles(pair.session.sessionId, batch.snapshot.entries, filesToSend);
            }
          } catch (err) {
            setStorageError(err instanceof Error ? err.message : 'BATCH_OFFER_FAILED');
          }
        }}
        onSendText={async text => {
          if (!textController.current) throw new Error('NOT_READY');
          await textController.current.sendText(text);
        }}
        lastReceivedText={lastReceivedText}
        snapshot={visibleBatch}
        progress={currentProgress}
        fileName={partOfBatch ? undefined : displayedFile?.name}
        direction={visibleBatch?.direction ?? displayedFile?.direction}
        resumeRequest={resumeRequest}
        unfinishedRecords={unfinishedRecords}
        remoteResumeFiles={remoteResumeFiles}
        isPaused={!!batch?.isPaused || currentProgress?.stage === 'paused'}
        autoResumedNotice={autoResumedNotice}
        onAcceptBatch={async () => {
          if (!batch) return;
          setStorageError('');
          try { await batch.accept(); } catch (err) {
            setStorageError((err as Error)?.name === 'NotAllowedError' ? 'DIRECTORY_PERMISSION_DENIED' : err instanceof Error ? err.message : 'BATCH_FAILED');
          }
        }}
        onRejectBatch={() => batch?.reject()}
        onPause={() => transfer?.pause()}
        onContinue={() => transfer?.continueCurrent()}
        onCancel={async keep => {
          const current = batchSnapshot?.entries[batchSnapshot.currentIndex];
          if (batch && current?.transferId === progress?.transferId) await batch.cancel(keep);
          else await transfer?.cancel(keep);
          if (!keep) setBatchSnapshot(null);
        }}
        onPreview={async (entry: BatchItem) => {
          try {
            const incoming = visibleBatch?.direction === 'receive';
            if (incoming) {
              const dir = batch?.currentDirectory;
              if (dir) {
                const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
                const file = await handle.getFile();
                setPreview({ file, name: entry.savedFileName ?? entry.name, mimeType: file.type || '' });
              }
            } else {
              const file = batch?.getFile(entry.transferId);
              if (file) setPreview({ file, name: file.name, mimeType: file.type || '' });
            }
          } catch {}
        }}
        onOpenFolder={async () => {
          try {
            if ('showOpenFilePicker' in window) {
              await (window as unknown as { showOpenFilePicker: () => Promise<unknown> }).showOpenFilePicker();
            }
          } catch {}
        }}
        onRetrySave={() => { void batch?.retrySave().catch(err => setStorageError(err instanceof Error ? err.message : 'EXPORT_FAILED')); }}
        onResumeQueue={() => { void batch?.resumeQueue().catch(err => setStorageError(err instanceof Error ? err.message : 'BATCH_FAILED')); }}
        onStartNew={() => { setBatchSnapshot(null); setProgress(null); setAutoResumedNotice(null); setStorageError(''); }}
        onResumeRecord={async record => {
          if (!batch) return;
          setResumeError('');
          try { await batch.resumeRecord(record); } catch (err) {
            setResumeError((err as Error)?.name === 'NotAllowedError' ? 'DIRECTORY_PERMISSION_DENIED' : err instanceof Error ? err.message : 'RESUME_FAILED');
          }
        }}
        onDiscardRecord={async transferId => {
          if (!historyStorage) return;
          await historyStorage.discard(transferId);
          await refreshUnfinished(historyStorage);
        }}
        onSelectAndResume={async file => {
          if (!transfer || !resumeRequest) return;
          setResumeError('');
          setWrongFileName(undefined);
          try {
            await transfer.resume(file, resumeRequest);
          } catch (err) {
            setWrongFileName(file.name);
            setResumeError(err instanceof Error ? err.message : 'TRANSFER_FAILED');
          }
        }}
        onRejectResume={() => {
          if (resumeRequest) transfer?.reject(resumeRequest.manifest.transferId);
          setResumeRequest(null);
          setResumeError('');
        }}
        resumeError={resumeError}
        wrongFileName={wrongFileName}
        workspaceError={storageError}
        onDismissWorkspaceError={() => { setStorageError(''); setResumeError(''); }}
      />
      {preview && (
        <MediaPreviewModal
          file={preview.file}
          fileName={preview.name}
          mimeType={preview.mimeType}
          onClose={() => setPreview(null)}
        />
      )}
      <footer>
        <span>Giữ màn hình mở khi đang truyền file · Gửi trực tiếp không qua máy chủ</span>
        {pair?.session.state === 'paired' && (
          <details className="footer-diagnostics">
            <summary>Chi tiết kết nối</summary>
            <DiagnosticsPanel pc={controller.current?.peerConnection ?? null} transfer={transfer} progress={displayProgress} />
          </details>
        )}
      </footer>
```

- [ ] **Step 2: Add responsive Light/Dark CSS in `src/web/src/styles/theme.css`**

Append to `src/web/src/styles/theme.css`:
```css
/* Consumer TransferWorkspace & Unified Progress */
.workspace-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.35rem;
  padding: 0.3rem;
  background: var(--pd-bg-card);
  border: 1px solid var(--pd-border);
  border-radius: 0.9rem;
  margin-bottom: 1rem;
}
.workspace-tab {
  min-height: 44px;
  border-radius: 0.65rem;
  background: transparent;
  color: var(--pd-text-muted);
  border: 0;
  font-weight: 600;
}
.workspace-tab.is-active {
  background: var(--pd-accent);
  color: #ffffff;
}
.text-toast-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-top: 0.85rem;
  padding: 0.65rem 0.9rem;
  border-radius: 0.75rem;
  background: var(--pd-bg-inset);
  border: 1px solid var(--pd-border);
}
.text-toast-content {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  flex: 1;
}
.text-toast-badge {
  font-size: 0.72rem;
  font-weight: 700;
  padding: 0.15rem 0.45rem;
  border-radius: 9999px;
  background: var(--pd-success-bg);
  color: var(--pd-success);
  white-space: nowrap;
}
.resume-banner-stack {
  display: grid;
  gap: 0.75rem;
  margin-bottom: 1rem;
}
.resume-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.9rem 1rem;
  border-radius: 0.95rem;
  background: var(--pd-warning-bg);
  border: 1px solid var(--pd-warning);
}
.resume-banner-info-only {
  background: var(--pd-accent-bg);
  border-color: var(--pd-accent);
}
.resume-banner-badge {
  display: block;
  font-size: 0.78rem;
  font-weight: 700;
  margin-bottom: 0.2rem;
}
.resume-banner-meta, .resume-banner-hint {
  margin: 0.15rem 0 0;
  font-size: 0.82rem;
  color: var(--pd-text-muted);
}
.resume-drop-picker {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 0.3rem;
  padding: 1.5rem 1rem;
  border: 2px dashed var(--pd-accent);
  border-radius: 0.9rem;
  background: var(--pd-bg-subtle);
  cursor: pointer;
}
.resume-drop-picker input[type="file"] {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.unified-progress-bar {
  width: 100%;
  height: 10px;
  border-radius: 9999px;
  border: 0;
  overflow: hidden;
  background: var(--pd-border);
  margin: 0.75rem 0 0.5rem;
}
.unified-progress-bar::-webkit-progress-bar { background: var(--pd-border); border-radius: 9999px; }
.unified-progress-bar::-webkit-progress-value { background: var(--pd-accent); border-radius: 9999px; }
.unified-progress-bar.bar-done::-webkit-progress-value { background: var(--pd-success); }
.unified-progress-bar.bar-paused::-webkit-progress-value { background: var(--pd-warning); }
.transfer-card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
}
.transfer-percent-badge {
  font-size: 1.5rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--pd-accent);
}
.transfer-rate-row {
  display: flex;
  justify-content: space-between;
  font-size: 0.82rem;
  color: var(--pd-text-muted);
}
.compact-batch-list {
  list-style: none;
  padding: 0;
  margin: 0.85rem 0 0.4rem;
  border: 1px solid var(--pd-border);
  border-radius: 0.75rem;
  overflow: hidden;
}
.compact-batch-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.55rem 0.75rem;
  font-size: 0.84rem;
}
.compact-batch-list li + li { border-top: 1px solid var(--pd-border); }
.compact-batch-list li.item-current { background: var(--pd-accent-bg); }
.cancel-confirm-box {
  margin-top: 0.9rem;
  padding: 0.9rem;
  border-radius: 0.85rem;
  background: var(--pd-warning-bg);
  border: 1px solid var(--pd-warning);
}
.danger-btn { color: var(--pd-danger); border-color: var(--pd-danger); }
.auto-resumed-banner {
  margin-bottom: 0.75rem;
  padding: 0.6rem 0.85rem;
  border-radius: 0.75rem;
  background: var(--pd-success-bg);
  color: var(--pd-success);
  font-size: 0.84rem;
  font-weight: 600;
}
.footer-diagnostics { margin-top: 0.5rem; text-align: left; }
```

- [ ] **Step 3: Run typecheck, unit tests, and production build**

Run:
```bash
pnpm --dir src/web run typecheck
pnpm --dir src/web run test:unit
pnpm --dir src/web run build
```
Expected: All 3 commands exit 0 with zero TypeScript errors and all unit tests passing.

- [ ] **Step 4: Remove retired legacy panels and commit**

```bash
git rm src/web/src/features/transfer/BatchTransferPanel.tsx src/web/src/features/transfer/TransferPanel.tsx src/web/src/features/storage/HistoryPanel.tsx
git add src/web/src/App.tsx src/web/src/app.css src/web/src/styles/theme.css
git commit -m "feat(app): integrate TransferWorkspace, 2-tier auto-resume, and remove legacy panels"
```

---

### Task 9: Update & Expand Playwright E2E Suite + Full Regression Verification

**Files:**
- Modify: [ui-transfer.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/harness/fixtures/ui-transfer.ts)
- Modify: [batch-sender-ui.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/batch-sender-ui.spec.ts)
- Modify: [batch-workflows.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/batch-workflows.spec.ts)
- Modify: [focused-transfer-ui.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/focused-transfer-ui.spec.ts)
- Modify: [progress.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/progress.spec.ts)
- Modify: [reconnection.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/reconnection.spec.ts)
- Modify: [resume.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/resume.spec.ts)
- Modify: [signaling-outage.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/signaling-outage.spec.ts)
- Modify: [vgo-features.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/vgo-features.spec.ts)
- Modify: [vgo-storage.spec.ts](file:///d:/Long/Repos/PeerDrop/src/web/tests/e2e/vgo-storage.spec.ts)

- [ ] **Step 1: Update shared UI helpers in `ui-transfer.ts` and existing E2E selectors**

Update `src/web/tests/harness/fixtures/ui-transfer.ts`:
```diff
 export async function acceptBatch(page:Page){
   await chooseSandboxDirectory(page);
-  await page.getByRole('button',{name:'Chấp nhận và chọn thư mục',exact:true}).click();
+  await page.getByRole('button',{name:'Chọn thư mục lưu & Nhận',exact:true}).click();
 }
 export async function openRecovery(page:Page){
-  const toggle=page.getByRole('button',{name:'Tiếp tục file chưa hoàn tất',exact:true});
-  await expect(toggle).toBeVisible();
-  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
+  await expect(page.getByTestId('resume-banner-region')).toBeVisible();
 }
 export async function expectVerified(page:Page){
   if(await page.getByTestId('batch-stage').count())
     await expect(page.getByTestId('batch-stage')).toHaveAttribute('data-stage','done',{timeout:30000});
-  await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage',/^(verified|saved)$/,{timeout:30000});
+  else
+    await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage',/^(verified|saved)$/,{timeout:30000});
 }
```

Update E2E specs for the new unified labels & 1-tap resume flow:
- `src/web/tests/e2e/batch-sender-ui.spec.ts`:
```diff
-  await page.getByRole('button', { name: `Gửi ${sampleFiles.length} file`, exact: true }).click();
+  await page.getByRole('button', { name: `Gửi ${sampleFiles.length} file ngay`, exact: true }).click();
...
-  await expect(owner.getByTestId('batch-stage')).toHaveText(/Đang chuẩn bị lượt gửi|Đang chờ chọn thư mục/);
-  await guest.getByRole('button', { name: 'Chấp nhận và chọn thư mục', exact: true }).click();
+  await expect(owner.getByTestId('batch-stage')).toHaveText(/Đang chuẩn bị file|Đang chờ máy kia xác nhận/);
+  await guest.getByRole('button', { name: 'Chọn thư mục lưu & Nhận', exact: true }).click();
...
-  await expect(owner.getByTestId('batch-stage')).toHaveText('Đã gửi toàn bộ file');
-  await expect(owner.getByTestId('batch-progress')).toContainText('2/2 file đã gửi');
+  await expect(owner.getByTestId('batch-stage')).toHaveText('Đã gửi xong toàn bộ');
+  await expect(owner.getByTestId('batch-progress')).toContainText('2/2 file đã gửi');
...
   await expect(owner.locator('.auto-cleaned-badge')).toHaveCount(0);
-  await expect(guest.getByTestId('batch-progress')).toContainText('2/2 file đã lưu');
-  await expect(guest.locator('.auto-cleaned-badge')).toHaveCount(2);
+  await expect(guest.getByTestId('batch-progress')).toContainText('2/2 file đã nhận');
+  await expect(guest.locator('.auto-cleaned-badge')).toHaveCount(0);
```
- `src/web/tests/e2e/vgo-features.spec.ts`: click tab `Gửi Tin nhắn` before filling text in `text_share_end_to_end`:
```ts
  await owner.getByRole('tab', { name: /Gửi Tin nhắn/ }).click();
```
- `src/web/tests/e2e/vgo-storage.spec.ts`: replace `'Chấp nhận tải về'` with `'Nhận và tải về máy'`, replace `'1/1 file đã lưu'` check with `getByTestId('batch-stage')` / `'1/1 file đã nhận'` or `'Đã nhận xong toàn bộ'`, and assert `expect(peers.guest.locator('.auto-cleaned-badge')).toHaveCount(0)`.
- `src/web/tests/e2e/batch-workflows.spec.ts`: update `'Chọn thư mục lưu & Nhận'`, `'Chọn lại thư mục & lưu'`, `'Gửi 2 file ngay'`, and update `unsupported_picker_and_rejected_batch_leave_no_received_file` to assert `'Nhận và tải về máy'` is visible (and `Từ chối` still rejects cleanly).
- `src/web/tests/e2e/focused-transfer-ui.spec.ts` & `src/web/tests/e2e/resume.spec.ts`: update `'Tiếp tục file'` -> `'Tiếp tục tải'`, replace 2-step resume click with 1-tap `setInputFiles`:
```diff
-  await peers.owner.getByLabel('Chọn file').setInputFiles(changed.path);await peers.owner.getByRole('button',{name:'Kiểm tra nguồn và tiếp tục',exact:true}).click();
+  await peers.owner.getByLabel('Chọn lại file để gửi tiếp').setInputFiles(changed.path);
```
- `src/web/tests/e2e/progress.spec.ts`: update `getByRole('progressbar', { name: 'Tiến trình nhận' })`, `'⏸ Tạm dừng'`, `'▶ Tiếp tục'`, and `getByTestId('active-transfer-card')` (`data-stage="paused"`).
- `src/web/tests/e2e/reconnection.spec.ts`: update `'Gửi 1 file'` -> `'Gửi 1 file ngay'`.
- `src/web/tests/e2e/signaling-outage.spec.ts`: replace `'Dừng lượt gửi'` click with:
```ts
  await peers.owner.getByRole('button', { name: 'Hủy', exact: true }).click();
  await peers.owner.getByRole('button', { name: 'Dừng & giữ phần tải dở', exact: true }).click();
```
And assert `await expect(peers.guest.getByTestId('resume-record')).toBeVisible()` instead of the old collapsed button.

- [ ] **Step 2: Add new E2E tests for unified progress, Tier-1 auto-resume, Tier-2 sync, and mobile resume**

Append to `src/web/tests/e2e/progress.spec.ts`:
```ts
test('single_unified_progress_bar_and_inline_cancel_confirm', async ({ app }) => {
  app.beforePeerLoad = page => page.addInitScript(() => Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true }));
  const f1 = await createFileFixture(app.artifactRoot, 2 * 1048576, 'one.bin');
  const f2 = await createFileFixture(app.artifactRoot, 2 * 1048576, 'two.bin');
  const peers = await pairUi(app);

  await peers.owner.getByLabel('Chọn file gửi', { exact: true }).setInputFiles([f1.path, f2.path]);
  await peers.owner.getByRole('button', { name: 'Gửi 2 file ngay', exact: true }).click();
  await acceptBatch(peers.guest);

  await expect.poll(() => peers.guest.getByTestId('transfer-counters').getAttribute('data-received').then(Number)).toBeGreaterThan(0);
  await expect(peers.owner.locator('progress')).toHaveCount(1);
  await expect(peers.guest.locator('progress')).toHaveCount(1);

  await peers.guest.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(peers.guest.getByRole('button', { name: 'Dừng & giữ phần tải dở', exact: true })).toBeVisible();
  await expect(peers.guest.getByRole('button', { name: 'Hủy và xóa hẳn', exact: true })).toBeVisible();
  await peers.guest.getByRole('button', { name: 'Dừng & giữ phần tải dở', exact: true }).click();
  await expect(peers.guest.getByTestId('resume-record')).toBeVisible();
});
```

Append to `src/web/tests/e2e/resume.spec.ts`:
```ts
test('two_way_resume_available_and_mobile_fallback_resume', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = page => page.addInitScript(() => Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true, stallAfterBytes: 1048576 }));
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'mobile-resume.bin');
  let peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable', '1048576');

  app.beforePeerLoad = undefined;
  peers = await app.reopenPeers(peers);
  await pairUi(app, peers);

  // Sender sees remote-resume-hint immediately upon pairing via RESUME_AVAILABLE
  await expect(peers.owner.getByTestId('remote-resume-hint')).toContainText('mobile-resume.bin');

  // Simulate mobile guest without directory picker
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  await peers.guest.getByTestId('resume-record').getByRole('button', { name: 'Tiếp tục tải', exact: true }).click();
  await expect(peers.owner.getByTestId('resume-source-request')).toContainText('mobile-resume.bin');
  // 1-tap: selecting the file automatically resumes without clicking a second button
  await peers.owner.getByLabel('Chọn lại file để gửi tiếp').setInputFiles(fixture.path);

  await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute('data-stage', /^(verified|saved)$/, { timeout: 30000 });
  const saved = await storedFile(peers.guestContext, app.origin, 'mobile-resume.bin');
  expect(saved).toMatchObject({ size: fixture.size, hash: fixture.sha256 });
});
```

Append Tier-1 test to `src/web/tests/e2e/reconnection.spec.ts` (importing `observeNativeSends` from `../harness/fixtures/ui-transfer`):
```ts
test('in_session_reconnect_auto_resumes_from_ram_cache', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = async page => {
    await observeNativeSends(page);
    await page.addInitScript(() => Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true, stallAfterBytes: 1048576 }));
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'auto-resume.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable', '1048576');

  // Drop DataChannel mid-transfer without reloading either page
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].close());
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'failed');
  await expect(peers.guest.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'stopped');

  // Release storage stall and reconnect WebRTC within the same tab
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {});
    Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')?.();
  });
  await peers.owner.getByRole('button', { name: 'Thử lại kết nối trực tiếp', exact: true }).click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', { timeout: 20000 });
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', { timeout: 20000 });

  // Guest auto-sends RESUME_OFFER via interruptedTransferId and Owner auto-resumes from SessionFileCache (no ResumeSourcePrompt)
  await expect(peers.owner.getByTestId('resume-source-request')).toHaveCount(0);
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', /^(verified|saved)$/, { timeout: 30000 });
  expect(await storedFile(peers.guestContext, app.origin, 'auto-resume.bin')).toEqual({ stage: 'saved', size: fixture.size, hash: fixture.sha256 });
});
```

- [ ] **Step 3: Run full verification suite**

Run:
```bash
pnpm --dir src/web run typecheck
pnpm --dir src/web run test:unit
pnpm --dir src/web run build
pwsh -File scripts/Test-Local.ps1 -Layer E2E
```
Expected: Typecheck passes, all Vitest unit tests pass, Vite build succeeds, and `Test-Local.ps1 -Layer E2E` completes with 0 failures across `chromium` and `chromium-mobile`.

- [ ] **Step 4: Commit**

```bash
git add src/web/tests/
git commit -m "test(e2e): update selectors and add coverage for unified progress and 2-tier resume"
```
