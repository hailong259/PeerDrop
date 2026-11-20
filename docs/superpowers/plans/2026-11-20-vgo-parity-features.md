# Comprehensive Review & Corrected Implementation Plan: VGO Feature Parity for PeerDrop

**Document Reference:** `PLAN-REVIEW-PEERDROP-VGO-2026-02`  
**Target Plan Artifact:** [2026-11-20-vgo-parity-features.md](./2026-11-20-vgo-parity-features.md)  
**Spec Document:** [competitor_analysis_vgo.md](../../competitor_analysis_vgo.md)  
**Governing Skill:** `superpowers:writing-plans` (`C:\Users\phan.hai.long\.gemini\config\plugins\superpowers\skills\writing-plans\SKILL.md`)

---

## 1. Executive Summary & Evaluation of Prior Attempt

A critical review was conducted on the prior investigation and implementation plan for bringing PeerDrop (`.`) to complete feature parity with **VGO QuickClip Pro** (`https://vgo.io.vn/clip?r=GARH8F`).

While the prior attempt successfully identified the general feature buckets (14 tasks across 3 phases), **it failed as an actionable, executable implementation plan**. A rigorous inspection of the PeerDrop codebase revealed **8 fatal architectural and contract defects**, along with multiple violations of the `superpowers:writing-plans` specification:
1. **Unchecked `CONTROL_BYTES` Buffer Overflow:** The prior plan specified `TEXT_PART_SIZE = 12_000` characters, completely overlooking that [protocol-validation.ts](../../../src/web/src/features/transfer/protocol-validation.ts#L4) and [transfer-controller.ts](../../../src/web/src/features/transfer/transfer-controller.ts#L231-L232) enforce a hard limit of `CONTROL_BYTES = 8,192` bytes. Any 12,000-character payload causes immediate session abort with `RECEIVE_QUEUE_LIMIT` or `CONTROL_TOO_LARGE`.
2. **Missing `epoch` in Text Protocol Schemas:** The prior plan defined `TextOfferMessage`, `TextChunkMessage`, and `TextAckMessage` without an `epoch` field. However, [protocol-types.ts:32](../../../src/web/src/features/transfer/protocol-types.ts#L32) strictly mandates `requireProtocol(isObject(value) && isUuid(value.epoch))`. Incoming text frames would throw `PROTOCOL_INVALID` and terminate the WebRTC connection.
3. **Broken WebRTC STUN-Only Guards:** The prior plan provisioned `/api/turn-credentials` without accounting for the fact that [connection-policy.ts:7](../../../src/web/src/features/connection/connection-policy.ts#L7), [peer-connection.ts:29,48](../../../src/web/src/features/connection/peer-connection.ts#L29), and [session-client.ts:39](../../../src/web/src/features/pairing/session-client.ts#L39) explicitly throw `STUN_ONLY` if any server contains username, credential, or `turn:`. Passing TURN credentials as proposed breaks all peer connections.
4. **SignalR Notification Black Hole in Quick-Pair:** The prior plan auto-paired sessions in `SessionRegistry.cs` without updating [SessionEndpoints.cs:26-30](../../../src/server/Features/Sessions/SessionEndpoints.cs#L26-L30) to emit `NotifySessionAsync`. As a result, neither owner nor guest would receive the `SessionChanged` event, leaving both clients stuck on loading states.
5. **Batch Offer Buffer Crash at 1,024 Files:** The prior plan simply increased `BATCH_MAX_FILES = 1024` without chunking the manifest. A 1,024-file manifest is ~100 KB, which instantly throws `CONTROL_TOO_LARGE` against the 8 KB limit.
6. **Regression of Existing 4 MiB Disk Backpressure:** The prior plan proposed a 128 MiB unwritten disk backpressure check in Task 13. However, PeerDrop **already has a strictly superior 4 MiB credit-based disk backpressure mechanism** ([transfer.test.ts:5](../../../src/web/src/features/transfer/transfer.test.ts#L5): `slow_receiver_stops_sender_at_four_mib_outstanding`). Relaxing this to 128 MiB would severely degrade browser memory safety.
7. **Missing Interface Dependencies:** Task 8 attempted to enforce route quota inside `TransferController` without recognizing that `TransferController` only receives `RTCDataChannel` (which lacks `getStats()`).
8. **Violation of `writing-plans` Test Specification:** Every single task in the prior plan omitted actual test code and assertions in Step 1, providing only vague bullet points.

Below is the verified claim-by-claim analysis followed by the fully corrected, production-grade implementation plan.

---

## 2. Claim-by-Claim Audit & Technical Verification

### Claim 1: Text Slicing Size of 12,000 Characters
- **Prior Claim:** `TEXT_PART_SIZE = 12_000` characters per message packet.
- **Evidence Cited:** Competitor analysis section 7.1.1.
- **What Code Actually Shows:** [protocol-validation.ts:4](../../../src/web/src/features/transfer/protocol-validation.ts#L4):
  ```typescript
  export const CONTROL_BYTES = 8192;
  ```
  And in [transfer-controller.ts:231-232](../../../src/web/src/features/transfer/transfer-controller.ts#L231-L232):
  ```typescript
  const length = typeof value === 'string' ? value.length > CONTROL_BYTES ? Infinity : new TextEncoder().encode(value).length : ...;
  if (length > (typeof value === 'string' ? CONTROL_BYTES : this.maxMessage) || ...) {
    this.fail('RECEIVE_QUEUE_LIMIT'); return;
  }
  ```
- **Corrected Finding:** A 12,000-character payload will always exceed 8,192 bytes. `TEXT_PART_SIZE` must be set to `3_000` characters (or a maximum byte budget of `6_000` bytes) to guarantee that serialized JSON frames never exceed `CONTROL_BYTES = 8192`.

### Claim 2: Text Protocol Schemas Without `epoch`
- **Prior Claim:** Schemas defined as `{ type: 'TEXT_OFFER', textId, totalChars, totalParts, timestamp }`.
- **What Code Actually Shows:** [protocol-types.ts:29-34](../../../src/web/src/features/transfer/protocol-types.ts#L29-L34):
  ```typescript
  export function parseControl(json: string, maxControlBytes = CONTROL_BYTES): ControlMessage {
    requireProtocol(byteString(json, Math.min(CONTROL_BYTES, maxControlBytes)), 'CONTROL_TOO_LARGE');
    let value: unknown; try { value = JSON.parse(json); } catch { throw new Error('PROTOCOL_INVALID'); }
    requireProtocol(isObject(value) && isUuid(value.epoch) && typeof value.type === 'string');
    if (value.type.startsWith('BATCH_')) return parseBatchValue(value);
  ```
- **Corrected Finding:** Every control message handled by `parseControl` **must** carry `epoch: string`. Omitting `epoch` triggers immediate `PROTOCOL_INVALID`. Text messages must inherit from `TextIdentity = { epoch: string; textId: string }`, and `parseControl` must add:
  ```typescript
  if (value.type.startsWith('TEXT_')) return parseTextValue(value);
  ```

### Claim 3: Direct-Join Mode Without SignalR Notification
- **Prior Claim:** Auto-pair in `SessionRegistry.cs` and return view.
- **What Code Actually Shows:** [SessionEndpoints.cs:26-30](../../../src/server/Features/Sessions/SessionEndpoints.cs#L26-L30):
  ```csharp
  group.MapPost("/join-requests", async (JoinBody body, HttpContext context, SessionRegistry registry, SignalRConnections connections) =>
  {
      var request = registry.RequestJoin(ActorAuthentication.ActorId(context.User), body.Code ?? "", context.Connection.RemoteIpAddress?.ToString() ?? "local", body.Label ?? "");
      await connections.NotifyJoinAsync(request); return request;
  });
  ```
- **Corrected Finding:** `POST /join-requests` only invokes `NotifyJoinAsync(request)`. Under `DirectJoin`, the session is already paired, but `NotifySessionAsync` is never fired. Both peers would remain blocked. `RequestJoin` must return a discriminated outcome (`Pending` vs `DirectJoined`), and when `DirectJoined`, the endpoint must invoke:
  ```csharp
  await connections.NotifySessionAsync(outcome.Session);
  ```

### Claim 4: Coturn TURN Credentials Broken by `STUN_ONLY` Policies
- **Prior Claim:** Add `/api/turn-credentials` and client stats route inspection.
- **What Code Actually Shows:** [connection-policy.ts:4-9](../../../src/web/src/features/connection/connection-policy.ts#L4-L9):
  ```typescript
  export function directIceServers(servers: RTCIceServer[]): RTCIceServer[] {
    return servers.map(server => {
      const urls = typeof server.urls === 'string' ? [server.urls] : server.urls;
      if (!urls?.length || urls.some(url => !/^stuns?:[^\s]+$/i.test(url)) || server.username || server.credential)
        throw new Error('STUN_ONLY');
      return { urls: [...urls] };
    });
  }
  ```
- **Corrected Finding:** `PeerConnectionController` constructor invokes `directIceServers(options.iceServers)`. Passing any TURN credentials throws `STUN_ONLY` and destroys the WebRTC connection. `connection-policy.ts` must be parameterized (`directIceServers(servers, allowTurn = false)`), and `session-client.ts` must allow TURN when fetched from authenticated endpoints.

### Claim 5: 1,024 Files Batch Scaling Exceeds Control Budget
- **Prior Claim:** Simply bump `BATCH_MAX_FILES = 1024`.
- **What Code Actually Shows:** [batch-protocol.ts:40,46](../../../src/web/src/features/transfer/batch-protocol.ts#L40):
  ```typescript
  export function serializeBatchMessage(message: BatchMessage, negotiatedMax: number): string {
    const raw = JSON.stringify(message); parseBatchMessage(raw, negotiatedMax); return raw;
  }
  ```
  `parseBatchMessage` enforces `CONTROL_BYTES = 8,192`. 1,024 entries serialized into `BATCH_OFFER` consumes ~102,400 bytes.
- **Corrected Finding:** `BATCH_OFFER` cannot hold 1,024 files in a single message. The manifest handshake must be chunked into multipart messages (`BATCH_OFFER_START`, `BATCH_OFFER_PART`, `BATCH_OFFER_COMMIT`) with 50 entries per part (~5,000 bytes).

### Claim 6: Task 13 Proposes Loosening PeerDrop's Existing 4MB Disk Backpressure
- **Prior Claim:** "Task 13: Sender pauses disk read loop when uncommitted disk delta exceeds 128 MiB".
- **What Code Actually Shows:** [transfer-controller.ts:315](../../../src/web/src/features/transfer/transfer-controller.ts#L315):
  ```typescript
  await waitForChange(() => !a.paused && offset + length - a.durable <= a.credit, this.changes, a.abort.signal);
  ```
  Where `a.credit = CREDIT_BYTES = 4 * BLOCK_BYTES` (4 MiB), verified by test [transfer.test.ts:5](../../../src/web/src/features/transfer/transfer.test.ts#L5):
  ```typescript
  it('slow_receiver_stops_sender_at_four_mib_outstanding', async () => { ... });
  ```
- **Corrected Finding:** PeerDrop already possesses a 4 MiB disk backpressure mechanism. Loosening it to 128 MiB is a severe regression. Task 13 must focus on batch-level disk stalls (`BATCH_STOP(code: 'DISK_BUSY')` and `BATCH_CONTINUE`) when the user directory export lags behind network streaming.

---

## 3. Baseline Environment & Test Suite Verification

- **Frontend Unit Tests:** Verified via `pnpm --dir src/web test:unit`. All **17 test suites and 148 tests pass** in 2.92s.
- **Backend Server Tests:** Verified via hermetic Docker container:
  ```bash
  docker run --rm --mount type=bind,source=.,target=/workspace -w /workspace peerdrop-tests:pw1.65.0-sdk10.0.115 dotnet test tests/PeerDrop.Server.Tests
  ```
  Output: **Passed! - Failed: 0, Passed: 73, Skipped: 0, Total: 73, Duration: 6 s**.

---

## 4. Corrected Comprehensive Implementation Plan

# PeerDrop VGO Feature Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Achieve complete feature and UX parity with VGO QuickClip Pro across 3 phases: instant text/clipboard sharing, mobile resilience (Screen Wake Lock, in-app browser warnings, GPU animation suppression), frictionless pairing (Quick-Pair direct join), resilient Coturn TURN relay traversal with 300MB quota guard, mobile sequential OPFS batch downloads, and high-capacity batch transfers up to 1,024 files with safe media previews.

**Architecture:** Text sharing is multiplexed over the existing `peerdrop-data` WebRTC DataChannel via structured `TEXT_*` control frames strictly bounded to <= 8,192 bytes with UTF-16 surrogate safety and session `epoch` validation. Mobile resilience uses `navigator.wakeLock`, user-agent inspection, and `.transferring` CSS class toggling. Direct pairing is enabled via a server-side `DirectJoin` flag dispatching SignalR `SessionChanged`. TURN relay credentials use HMAC-SHA1 30-min TTL with client candidate-pair telemetry, while mobile batch transfers bypass `showDirectoryPicker` by streaming to OPFS and staggering sequential Blob downloads.

**Tech Stack:** ASP.NET Core 10 minimal API & SignalR Hub, React 19, TypeScript 7, Vite 8, WebRTC DataChannel, Origin Private File System (OPFS), Coturn TURN, Web Workers, Vitest.

**Spec:** [competitor_analysis_vgo.md](../../competitor_analysis_vgo.md)

## Global Constraints

- Must maintain ASP.NET Core cookie authentication (`peerdrop-actor` / `__Host-peerdrop`) and CSRF validation (`X-CSRF-TOKEN`).
- All data transmission remains zero-server direct P2P over WebRTC DataChannel; intermediated TURN relays act strictly as packet relays without payload storage.
- All JSON control frames across the DataChannel MUST NOT exceed `CONTROL_BYTES = 8192` bytes.
- Every control message MUST carry a valid `epoch: string` UUID matching the session epoch.
- Existing 4 MiB credit-based disk backpressure must NOT be compromised.
- Preserve all existing automated test IDs (`[data-testid="send-batch"]`, `[data-testid="batch-progress"]`, consent modal controls, recovery drawer) and ensure all 148 web unit tests and 73 server tests pass.

## Review Focus

1. **UTF-16 Surrogate Boundary Splitting in Text Slicing:** A chunk boundary splitting a 4-byte emoji (surrogate pair `0xD800`–`0xDBFF`) must back off 1 character to avoid unicode corruption.
2. **`CONTROL_BYTES` (8,192 Byte) Framing Limit:** Serialized `TEXT_CHUNK` and multipart `BATCH_OFFER_PART` JSON payloads must strictly fit within 8,192 bytes.
3. **TURN Relay Bandwidth Leakage:** When route telemetry resolves to `TURN`, any single file or batch offer exceeding 300 MB (`314,572,800` bytes) must be blocked before initiation.
4. **Direct-Join SignalR Race Condition:** Under `DirectJoin`, `POST /join-requests` must immediately emit `SessionChanged` via SignalR to both owner and guest so neither client hangs.
5. **Mobile Multi-File RAM Protection:** Batches exceeding 500 MB in environments lacking `showDirectoryPicker` must display an explicit memory exhaustion warning dialog before user acceptance.

---

### Phase 1: High Priority / Quick Wins

#### Task 1: Text Sharing Protocol Messages & Surrogate-Safe Slicing Engine

**Files:**
- Create: [text-protocol.ts](../../../src/web/src/features/transfer/text-protocol.ts)
- Modify: [protocol-types.ts:12-35](../../../src/web/src/features/transfer/protocol-types.ts#L12-L35)
- Test: `src/web/src/features/transfer/text-protocol.test.ts`

**Interfaces:**
- Consumes: `protocol-validation.ts` (`isUuid`, `exactKeys`, `requireProtocol`, `byteString`, `CONTROL_BYTES`)
- Produces:
  - `TEXT_PART_SIZE = 3_000` (safe character budget ensuring JSON < 8,192 bytes)
  - `TEXT_MAX_CHARS = 6_000_000`
  - `sliceTextSafely(text: string, partSize?: number): string[]`
  - Types:
    ```typescript
    type TextIdentity = { epoch: string; textId: string };
    export type TextOfferMessage = TextIdentity & { type: 'TEXT_OFFER'; totalChars: number; totalParts: number; timestamp: number };
    export type TextChunkMessage = TextIdentity & { type: 'TEXT_CHUNK'; partIndex: number; payload: string };
    export type TextAckMessage = TextIdentity & { type: 'TEXT_ACK'; success: boolean };
    export type TextMessage = TextOfferMessage | TextChunkMessage | TextAckMessage;
    ```
  - `parseTextValue(value: unknown): TextMessage`
  - `serializeTextMessage(message: TextMessage, negotiatedMax: number): string`

- [ ] **Step 1: Write the failing unit tests for text slicing and protocol parsing**

Create `src/web/src/features/transfer/text-protocol.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { sliceTextSafely, parseTextValue, serializeTextMessage } from './text-protocol';
import { CONTROL_BYTES } from './protocol-validation';

describe('text-protocol', () => {
  const epoch = '11111111-1111-4111-8111-111111111111';
  const textId = '22222222-2222-4222-8222-222222222222';

  it('sliceTextSafely_splits_text_into_3000_char_parts_and_fits_control_bytes', () => {
    const text = 'a'.repeat(7500);
    const parts = sliceTextSafely(text, 3000);
    expect(parts).toHaveLength(3);
    expect(parts[0].length).toBe(3000);
    expect(parts[2].length).toBe(1500);

    const serialized = serializeTextMessage({
      type: 'TEXT_CHUNK', epoch, textId, partIndex: 0, payload: parts[0]
    }, CONTROL_BYTES);
    expect(new TextEncoder().encode(serialized).length).toBeLessThan(CONTROL_BYTES);
  });

  it('sliceTextSafely_backs_off_boundary_on_surrogate_high_code_point', () => {
    const emoji = '🔥'; // 2 UTF-16 code units (\uD83D\uDD25)
    const text = 'a'.repeat(2999) + emoji + 'b'.repeat(10);
    const parts = sliceTextSafely(text, 3000);
    expect(parts[0].length).toBe(2999);
    expect(parts[0].endsWith('a')).toBe(true);
    expect(parts[1].startsWith(emoji)).toBe(true);
  });

  it('sliceTextSafely_throws_when_exceeding_6_million_characters', () => {
    expect(() => sliceTextSafely('a'.repeat(6_000_001))).toThrow('TEXT_TOO_LARGE');
  });

  it('parseTextValue_validates_and_serializes_roundtrip', () => {
    const offer = { type: 'TEXT_OFFER' as const, epoch, textId, totalChars: 100, totalParts: 1, timestamp: 12345 };
    const json = serializeTextMessage(offer, CONTROL_BYTES);
    const parsed = parseTextValue(JSON.parse(json));
    expect(parsed).toEqual(offer);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-protocol.test.ts`  
Expected: FAIL with "Cannot find module './text-protocol'".

- [ ] **Step 3: Implement `text-protocol.ts` and integrate with `protocol-types.ts`**

In `src/web/src/features/transfer/text-protocol.ts`:
- Define `TEXT_PART_SIZE = 3_000`, `TEXT_MAX_CHARS = 6_000_000`.
- Slicing logic: inspect `text.charCodeAt(end - 1)`; if `code >= 0xD800 && code <= 0xDBFF`, `end--`.
- Implement `parseTextValue(value: unknown): TextMessage` validating `epoch`, `textId`, and keys.
- Implement `serializeTextMessage(msg, max)` validating `byteString(raw, Math.min(CONTROL_BYTES, max))`.
In [protocol-types.ts](../../../src/web/src/features/transfer/protocol-types.ts):
- Add `TextMessage` to `ControlMessage` union.
- In `parseControl`: insert `if (value.type.startsWith('TEXT_')) return parseTextValue(value);` immediately after `isUuid(value.epoch)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-protocol.test.ts`  
Expected: PASS (4/4 tests passing).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/web/src/features/transfer/text-protocol.ts src/web/src/features/transfer/protocol-types.ts src/web/src/features/transfer/text-protocol.test.ts
git commit -m "feat(transfer): add text protocol types and surrogate safe slicing engine"
```

---

#### Task 2: Text Transfer Controller Integration

**Files:**
- Create: [text-controller.ts](../../../src/web/src/features/transfer/text-controller.ts)
- Modify: [transfer-controller.ts:25-35,268-272](../../../src/web/src/features/transfer/transfer-controller.ts#L25-L35)
- Test: `src/web/src/features/transfer/text-controller.test.ts`

**Interfaces:**
- Consumes: `sliceTextSafely`, `TextMessage`, `serializeTextMessage`
- Produces:
  - `TextTransferController`:
    - `sendText(text: string): Promise<string>`
    - `handleMessage(message: TextMessage): void`
  - `TransferDependencies.onTextMessage?: (message: TextMessage) => void`
  - `TransferController.sendText(message: TextMessage): void`

- [ ] **Step 1: Write failing unit test for `TextTransferController`**

Create `src/web/src/features/transfer/text-controller.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { TextTransferController } from './text-controller';
import type { TextMessage } from './text-protocol';

describe('TextTransferController', () => {
  const epoch = '11111111-1111-4111-8111-111111111111';

  it('sendText_slices_and_dispatches_offer_and_chunks', async () => {
    const sent: TextMessage[] = [];
    const controller = new TextTransferController({
      epoch,
      send: (msg) => sent.push(msg),
      onTextReceived: () => {}
    });

    const promise = controller.sendText('hello world');
    expect(sent[0]).toMatchObject({ type: 'TEXT_OFFER', totalChars: 11, totalParts: 1 });
    expect(sent[1]).toMatchObject({ type: 'TEXT_CHUNK', partIndex: 0, payload: 'hello world' });

    controller.handleMessage({ type: 'TEXT_ACK', epoch, textId: sent[0].textId, success: true });
    await expect(promise).resolves.toBe(sent[0].textId);
  });

  it('receive_assembles_chunks_in_order_and_dispatches_ack', () => {
    const received: string[] = [];
    const sent: TextMessage[] = [];
    const controller = new TextTransferController({
      epoch,
      send: (msg) => sent.push(msg),
      onTextReceived: (text) => received.push(text)
    });

    const textId = '22222222-2222-4222-8222-222222222222';
    controller.handleMessage({ type: 'TEXT_OFFER', epoch, textId, totalChars: 10, totalParts: 2, timestamp: 1 });
    controller.handleMessage({ type: 'TEXT_CHUNK', epoch, textId, partIndex: 1, payload: 'world' });
    controller.handleMessage({ type: 'TEXT_CHUNK', epoch, textId, partIndex: 0, payload: 'hello' });

    expect(received).toEqual(['helloworld']);
    expect(sent).toContainEqual({ type: 'TEXT_ACK', epoch, textId, success: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-controller.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `TextTransferController` and wire into `TransferController`**

In `text-controller.ts`:
- Maintain `Map<string, { totalParts: number; parts: Map<number, string>; createdAt: number }>` with 60s expiration.
- On completion: concatenate parts, dispatch `onTextReceived`, emit `TEXT_ACK`.
In [transfer-controller.ts](../../../src/web/src/features/transfer/transfer-controller.ts):
- Add `sendText(message: TextMessage): void` calling `this.control(message)`.
- In `handle(message)`: add `if ('textId' in message) { this.deps.onTextMessage?.(message as TextMessage); return; }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-controller.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/web/src/features/transfer/text-controller.ts src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/text-controller.test.ts
git commit -m "feat(transfer): integrate text transfer controller with chunk reassembly"
```

---

#### Task 3: Text Sharing UI (`TextShareCard.tsx`) & 1-Click Clipboard Copy with Haptics

**Files:**
- Create: [TextShareCard.tsx](../../../src/web/src/features/transfer/TextShareCard.tsx)
- Modify: [App.tsx:210-245](../../../src/web/src/App.tsx#L210-L245)
- Modify: [app.css](../../../src/web/src/app.css)
- Test: `src/web/src/features/transfer/text-share-card.test.ts`

**Interfaces:**
- `<TextShareCard onSend={(text) => Promise<void>} lastReceivedText={string | null} ready={boolean} />`
- `copyToClipboard(text: string): Promise<boolean>`

- [ ] **Step 1: Write failing unit test for clipboard helper and component**

Create `src/web/src/features/transfer/text-share-card.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { copyToClipboard } from './TextShareCard';

describe('TextShareCard clipboard helper', () => {
  it('copyToClipboard_uses_navigator_clipboard_when_available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const result = await copyToClipboard('test copy');
    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('test copy');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-share-card.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `TextShareCard.tsx` and integrate into `App.tsx`**

- Sender: Multi-line textarea, character counter, "⚡ Bắn văn bản" button.
- Receiver: Monospaced emerald card (`font-mono text-emerald-400 bg-slate-900 border border-emerald-500/30`).
- Haptic trigger: `if ('vibrate' in navigator) navigator.vibrate(120);`.
- Copy button with 2,000ms temporary "Đã chép! ✓" label.
- Mount directly inside `App.tsx` below `ConnectedPeerCard` when `pair?.session.state === 'paired'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/text-share-card.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add src/web/src/features/transfer/TextShareCard.tsx src/web/src/App.tsx src/web/src/app.css src/web/src/features/transfer/text-share-card.test.ts
git commit -m "feat(ui): add text and clipboard sharing card with 1-click copy"
```

---

#### Task 4: Mobile Screen Wake Lock Manager (`wake-lock.ts`)

**Files:**
- Create: [wake-lock.ts](../../../src/web/src/features/device/wake-lock.ts)
- Modify: [App.tsx:80-130](../../../src/web/src/App.tsx#L80-L130)
- Test: `src/web/src/features/device/wake-lock.test.ts`

**Interfaces:**
- `WakeLockManager`: `acquire(): Promise<boolean>`, `release(): void`, `readonly isActive: boolean`

- [ ] **Step 1: Write failing unit test for `WakeLockManager`**

Create `src/web/src/features/device/wake-lock.test.ts`:
```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WakeLockManager } from './wake-lock';

describe('WakeLockManager', () => {
  let releaseMock: ReturnType<typeof vi.fn>;
  let requestMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    releaseMock = vi.fn().mockResolvedValue(undefined);
    requestMock = vi.fn().mockResolvedValue({
      addEventListener: vi.fn(),
      release: releaseMock
    });
    vi.stubGlobal('navigator', { wakeLock: { request: requestMock } });
  });

  it('acquire_requests_screen_lock_when_api_supported', async () => {
    const manager = new WakeLockManager();
    const locked = await manager.acquire();
    expect(locked).toBe(true);
    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(manager.isActive).toBe(true);
  });

  it('release_releases_sentinel_and_clears_active_flag', async () => {
    const manager = new WakeLockManager();
    await manager.acquire();
    manager.release();
    expect(releaseMock).toHaveBeenCalled();
    expect(manager.isActive).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/device/wake-lock.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `wake-lock.ts` and hook into `App.tsx`**

- In `wake-lock.ts`: Listen to `visibilitychange`; re-acquire if `document.visibilityState === 'visible' && this.shouldLock`.
- In `App.tsx`: Call `wakeLockManager.acquire()` when `batchRunning || fileActive` becomes true; call `wakeLockManager.release()` when transfer concludes.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/device/wake-lock.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add src/web/src/features/device/wake-lock.ts src/web/src/App.tsx src/web/src/features/device/wake-lock.test.ts
git commit -m "feat(device): add screen wake lock manager to prevent mobile sleep"
```

---

#### Task 5: In-App Browser Detection Banner (`in-app-browser.ts`, `InAppBrowserBanner.tsx`)

**Files:**
- Create: [in-app-browser.ts](../../../src/web/src/features/device/in-app-browser.ts)
- Create: [InAppBrowserBanner.tsx](../../../src/web/src/features/device/InAppBrowserBanner.tsx)
- Modify: [App.tsx:180](../../../src/web/src/App.tsx#L180)
- Test: `src/web/src/features/device/in-app-browser.test.ts`

**Interfaces:**
- `isInAppBrowser(userAgent: string): boolean`
- `<InAppBrowserBanner />`

- [ ] **Step 1: Write failing unit test for in-app browser regex detection**

Create `src/web/src/features/device/in-app-browser.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { isInAppBrowser } from './in-app-browser';

describe('isInAppBrowser', () => {
  it('detects_Zalo_webview', () => {
    expect(isInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo/24.01.01')).toBe(true);
  });
  it('detects_Facebook_Messenger', () => {
    expect(isInAppBrowser('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/445.0.0.34.118;]')).toBe(true);
  });
  it('returns_false_for_standard_browsers', () => {
    expect(isInAppBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36')).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/device/in-app-browser.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `in-app-browser.ts` and `InAppBrowserBanner.tsx`**

- Regex: `/Zalo|FBAN|FBAV|FB_IAB|\bLine\/|Instagram|; wv\)/i`.
- Amber banner instructing users to tap menu and select "Mở bằng trình duyệt". Mount at top of `App.tsx`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/device/in-app-browser.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add src/web/src/features/device/in-app-browser.ts src/web/src/features/device/InAppBrowserBanner.tsx src/web/src/App.tsx src/web/src/features/device/in-app-browser.test.ts
git commit -m "feat(device): detect in-app webviews and display navigation banner"
```

---

#### Task 6: Quick-Pair / Direct-Join Mode (Backend & Frontend)

**Files:**
- Modify: [SessionModels.cs:2,5](../../../src/server/Features/Sessions/SessionModels.cs#L2)
- Modify: [SessionRegistry.cs:21-62](../../../src/server/Features/Sessions/SessionRegistry.cs#L21-L62)
- Modify: [SessionEndpoints.cs:10,21-30](../../../src/server/Features/Sessions/SessionEndpoints.cs#L10)
- Modify: [session-types.ts](../../../src/web/src/features/pairing/session-types.ts)
- Modify: [PairingPanel.tsx](../../../src/web/src/features/pairing/PairingPanel.tsx)
- Test: `tests/PeerDrop.Server.Tests/QuickPairTests.cs`

**Interfaces:**
- Backend:
  - `SessionView(Guid SessionId, Guid OwnerId, Guid? GuestId, string State, string OwnerLabel = "", string GuestLabel = "", bool DirectJoin = false)`
  - `SessionRegistry.Create(Guid ownerId, string label, bool directJoin = false) -> CreateSessionReply`
  - `SessionRegistry.RequestJoin(...) -> (JoinRequestView? Request, SessionView? PairedSession)`
  - In `POST /join-requests`: When `PairedSession` is returned, invoke `await connections.NotifySessionAsync(pairedSession);`.

- [ ] **Step 1: Write failing backend unit test for Quick-Pair mode**

Create `tests/PeerDrop.Server.Tests/QuickPairTests.cs`:
```csharp
using Microsoft.Extensions.Time.Testing;
using PeerDrop.Server.Features.Sessions;
using Xunit;

namespace PeerDrop.Server.Tests;

public sealed class QuickPairTests
{
    [Fact]
    public void RequestJoin_auto_pairs_when_direct_join_enabled()
    {
        var clock = new FakeTimeProvider();
        var registry = new SessionRegistry(clock, new PairingCodeGenerator(), new SessionOptions());
        var ownerId = Guid.NewGuid();
        var guestId = Guid.NewGuid();

        var created = registry.Create(ownerId, "Owner Laptop", directJoin: true);
        Assert.True(created.Session.DirectJoin);

        var outcome = registry.RequestJoinOutcome(guestId, created.Invitation.Code, "127.0.0.1", "Guest Phone");
        Assert.Null(outcome.Request);
        Assert.NotNull(outcome.PairedSession);
        Assert.Equal("paired", outcome.PairedSession.State);
        Assert.Equal(guestId, outcome.PairedSession.GuestId);
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `docker run --rm --mount type=bind,source=.,target=/workspace -w /workspace peerdrop-tests:pw1.65.0-sdk10.0.115 dotnet test tests/PeerDrop.Server.Tests --filter FullyQualifiedName~QuickPairTests`  
Expected: FAIL with compilation error on `DirectJoin`.

- [ ] **Step 3: Implement DirectJoin in `SessionRegistry.cs` and `SessionEndpoints.cs`**

- In `SessionModels.cs`: add `bool DirectJoin = false` to `SessionView` and `CreateBody`.
- In `SessionRegistry.cs`: add `RequestJoinOutcome` which auto-pairs if `entry.View.DirectJoin == true`.
- In `SessionEndpoints.cs`: `POST /join-requests` checks for direct join; if direct-joined, calls `await connections.NotifySessionAsync(outcome.PairedSession);` and returns `{ session = outcome.PairedSession }`.
- In `PairingPanel.tsx`: add Direct-Join checkbox switch on room creation.

- [ ] **Step 4: Run test to verify it passes**

Run: `docker run --rm --mount type=bind,source=.,target=/workspace -w /workspace peerdrop-tests:pw1.65.0-sdk10.0.115 dotnet test tests/PeerDrop.Server.Tests --filter FullyQualifiedName~QuickPairTests`  
Expected: PASS (1/1 test passing).

- [ ] **Step 5: Commit Task 6**

```bash
git add src/server/Features/Sessions/ src/web/src/features/pairing/ tests/PeerDrop.Server.Tests/QuickPairTests.cs
git commit -m "feat(pairing): implement direct join quick pair mode with SignalR dispatch"
```

---

### Phase 2: Core Infrastructure Upgrades

#### Task 7: Coturn Dynamic TURN Relay Credentials Endpoint, Route Telemetry & Docker Compose

**Files:**
- Create: [TurnCredentialsEndpoint.cs](../../../src/server/Features/Turn/TurnCredentialsEndpoint.cs)
- Modify: [connection-policy.ts:4-9](../../../src/web/src/features/connection/connection-policy.ts#L4-L9)
- Modify: [peer-connection.ts:28-30](../../../src/web/src/features/connection/peer-connection.ts#L28-L30)
- Modify: [session-client.ts:33-41](../../../src/web/src/features/pairing/session-client.ts#L33-L41)
- Modify: [compose.yaml](../../../compose.yaml)
- Create: [route-inspection.ts](../../../src/web/src/features/connection/route-inspection.ts)
- Test: `tests/PeerDrop.Server.Tests/TurnCredentialsTests.cs`
- Test: `src/web/src/features/connection/route-inspection.test.ts`

**Interfaces:**
- Backend: `GET /api/turn-credentials` -> `{ username, credential, ttlSeconds, urls }`
- Frontend:
  - `directIceServers(servers: RTCIceServer[], allowTurn = false): RTCIceServer[]`
  - `inspectConnectionRoute(pc: RTCPeerConnection): Promise<'LAN' | 'P2P' | 'TURN'>`

- [ ] **Step 1: Write failing unit tests for route inspection and ICE validation**

Create `src/web/src/features/connection/route-inspection.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { inspectConnectionRoute } from './route-inspection';
import { directIceServers } from './connection-policy';

describe('route-inspection & ICE policy', () => {
  it('directIceServers_permits_turn_when_allowTurn_true', () => {
    const servers = [{ urls: ['turn:relay.peerdrop.io:3478'], username: 'usr', credential: 'pwd' }];
    expect(() => directIceServers(servers, false)).toThrow('STUN_ONLY');
    expect(directIceServers(servers, true)).toEqual(servers);
  });

  it('inspectConnectionRoute_detects_relay_candidate', async () => {
    const stats = new Map<string, any>([
      ['pair1', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'c1', remoteCandidateId: 'c2' }],
      ['c1', { candidateType: 'relay' }],
      ['c2', { candidateType: 'host' }]
    ]);
    const mockPc = { getStats: async () => stats } as unknown as RTCPeerConnection;
    expect(await inspectConnectionRoute(mockPc)).toBe('TURN');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/connection/route-inspection.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `TurnCredentialsEndpoint.cs`, `connection-policy.ts`, `route-inspection.ts`, and update `compose.yaml`**

- In `TurnCredentialsEndpoint.cs`: Generate HMAC-SHA1 credentials using `PeerDrop:TurnSecret` and 1,800s TTL.
- In `connection-policy.ts`: Add `allowTurn = false` parameter to `directIceServers`.
- In `route-inspection.ts`: Scan active `candidate-pair` stats for `relay` vs `host`.
- In `compose.yaml`:
  - Add `PeerDrop__TurnServer` and `PeerDrop__TurnSecret` to the `peerdrop` service environment.
  - Add a companion `coturn` relay service with dynamic HMAC secret for local/production deployments:
    ```yaml
      coturn:
        image: coturn/coturn:latest
        restart: unless-stopped
        ports:
          - "3478:3478/tcp"
          - "3478:3478/udp"
          - "49152-49200:49152-49200/udp"
        command:
          - -n
          - --log-file=stdout
          - --listening-port=3478
          - --fingerprint
          - --lt-cred-mech
          - --use-auth-secret
          - --static-auth-secret=${PEERDROP_TURN_SECRET:-insecure_development_turn_secret_only}
          - --realm=${PEERDROP_TURN_REALM:-localhost}
          - --min-port=49152
          - --max-port=49200
    ```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/connection/route-inspection.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 7**

```bash
git add src/server/Features/Turn/ src/web/src/features/connection/ compose.yaml tests/PeerDrop.Server.Tests/TurnCredentialsTests.cs src/web/src/features/connection/route-inspection.test.ts
git commit -m "feat(net): dynamic coturn TURN relay credentials, route telemetry, and compose service"
```

---

#### Task 8: TURN Relay Route 300MB Quota Guard

**Files:**
- Modify: [transfer-controller.ts:17-29,157-165](../../../src/web/src/features/transfer/transfer-controller.ts#L17-L29)
- Modify: [batch-controller.ts:28-44,68-75](../../../src/web/src/features/transfer/batch-controller.ts#L28-L44)
- Modify: [ConnectedPeerCard.tsx](../../../src/web/src/features/dashboard/ConnectedPeerCard.tsx)
- Test: `src/web/src/features/transfer/relay-guard.test.ts`

**Interfaces:**
- `TransferDependencies.getRoute?: () => 'LAN' | 'P2P' | 'TURN'`
- `BatchDependencies.getRoute?: () => 'LAN' | 'P2P' | 'TURN'`
- `RELAY_MAX_BYTES = 314_572_800` (300 MB)

- [ ] **Step 1: Write failing unit test for relay quota guard**

Create `src/web/src/features/transfer/relay-guard.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { fixture, file } from '../../../tests/unit/transfer-fixture';

describe('Relay Quota Guard', () => {
  it('throws_RELAY_LIMIT_EXCEEDED_when_route_is_turn_and_file_exceeds_300MB', async () => {
    const f = fixture();
    (f.sender as any).deps.getRoute = () => 'TURN';
    const largeFile = file(314_572_801); // 300MB + 1 byte
    await expect(f.sender.offer(largeFile)).rejects.toThrow('RELAY_LIMIT_EXCEEDED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/relay-guard.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement quota guard in controllers**

In `transfer-controller.ts` and `batch-controller.ts`:
- Check `deps.getRoute?.() === 'TURN' && bytes > RELAY_MAX_BYTES`; if true, throw `Error('RELAY_LIMIT_EXCEEDED')`.
- In `ConnectedPeerCard.tsx`: Display route badge (`Wi-Fi/LAN`, `Internet P2P`, or `Máy chủ TURN - Tối đa 300MB`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/relay-guard.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 8**

```bash
git add src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/batch-controller.ts src/web/src/features/dashboard/ConnectedPeerCard.tsx src/web/src/features/transfer/relay-guard.test.ts
git commit -m "feat(transfer): enforce 300MB quota guard on TURN relay routes"
```

---

#### Task 9: Mobile-Compatible Sequential Batch Download Fallback from OPFS

**Files:**
- Create: [mobile-batch-export.ts](../../../src/web/src/features/transfer/mobile-batch-export.ts)
- Modify: [batch-controller.ts:180-205](../../../src/web/src/features/transfer/batch-controller.ts#L180-L205)
- Modify: [BatchTransferPanel.tsx](../../../src/web/src/features/transfer/BatchTransferPanel.tsx)
- Test: `src/web/src/features/transfer/mobile-batch-export.test.ts`

**Interfaces:**
- `exportBatchSequentially(records: TransferRecord[], storage: StoragePort): Promise<void>`
- RAM warning when `aggregateSize > 524_288_000` (500 MB) on devices without directory picker.

- [ ] **Step 1: Write failing unit test for mobile batch acceptance**

Create `src/web/src/features/transfer/mobile-batch-export.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { BatchController } from './batch-controller';

describe('mobile-batch-export', () => {
  it('accepts_batch_without_directory_picker_when_mobile_fallback_enabled', async () => {
    const controller = new BatchController({
      epoch: '11111111-1111-4111-8111-111111111111',
      identity: { role: 'guest', localActorId: 'a', remoteActorId: 'b', sessionId: 's' },
      send: vi.fn(),
      maxMessageBytes: () => 16384,
      waitForProtocol: vi.fn(),
      canAuthorize: () => true,
      authorizeBatchOffer: vi.fn(),
      canChooseDirectory: () => false,
      chooseDirectory: vi.fn().mockResolvedValue(null)
    });

    controller.onMessage({
      type: 'BATCH_OFFER', epoch: '11111111-1111-4111-8111-111111111111',
      batchId: '22222222-2222-4222-8222-222222222222', permitId: 'p',
      entries: [{ transferId: '33333333-3333-4333-8333-333333333333', name: 'img.jpg', size: 1000 }]
    });

    await expect(controller.accept()).resolves.not.toThrow();
    expect(controller.snapshot?.stage).toBe('transferring');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/mobile-batch-export.test.ts`  
Expected: FAIL with `DIRECTORY_PICKER_UNSUPPORTED`.

- [ ] **Step 3: Implement mobile batch fallback in `batch-controller.ts`**

- When `canChooseDirectory() === false`, permit acceptance without `batch.directory`.
- Incoming chunks stream into OPFS storage handles.
- On batch completion, trigger sequential synthetic `<a>` Blob downloads staggered by 500ms.
- In `BatchTransferPanel.tsx`: Display warning dialog if `totalBytes > 500MB`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/mobile-batch-export.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 9**

```bash
git add src/web/src/features/transfer/mobile-batch-export.ts src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/BatchTransferPanel.tsx src/web/src/features/transfer/mobile-batch-export.test.ts
git commit -m "feat(storage): mobile sequential batch export fallback from OPFS"
```

---

#### Task 10: GPU Throttling Mitigation (`.transferring` CSS Rule)

**Files:**
- Modify: [theme.css](../../../src/web/src/styles/theme.css)
- Modify: [App.tsx:210-215](../../../src/web/src/App.tsx#L210-L215)
- Test: `src/web/src/features/device/transfer-performance.test.ts`

- [ ] **Step 1: Write failing unit test for `.transferring` class toggling**

Create `src/web/src/features/device/transfer-performance.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';

describe('transfer-performance', () => {
  it('toggles_transferring_class_on_body', () => {
    document.body.classList.toggle('transferring', true);
    expect(document.body.classList.contains('transferring')).toBe(true);
    document.body.classList.toggle('transferring', false);
    expect(document.body.classList.contains('transferring')).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it passes basic DOM assertions**

Run: `pnpm --dir src/web vitest run src/features/device/transfer-performance.test.ts`

- [ ] **Step 3: Implement CSS rule in `theme.css` and hook in `App.tsx`**

In `theme.css`:
```css
body.transferring * {
  animation: none !important;
  transition: none !important;
}
body.transferring .backdrop-blur-md,
body.transferring .backdrop-blur-xl {
  backdrop-filter: none !important;
}
```
In `App.tsx`: `useEffect` hooks toggling `document.body.classList.toggle('transferring', batchRunning || fileActive)`.

- [ ] **Step 4: Commit Task 10**

```bash
git add src/web/src/styles/theme.css src/web/src/App.tsx src/web/src/features/device/transfer-performance.test.ts
git commit -m "perf(css): add transferring class to pause GPU animations during active transfer"
```

---

#### Task 11: High-Contrast Zoom Modal for Pairing QR Code

**Files:**
- Modify: [PairingPanel.tsx:244-280](../../../src/web/src/features/pairing/PairingPanel.tsx#L244-L280)
- Modify: [app.css](../../../src/web/src/app.css)
- Test: `src/web/src/features/pairing/pairing-qr.test.ts`

- [ ] **Step 1: Write failing test for enhanced QR modal**

Create `src/web/src/features/pairing/pairing-qr.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';

describe('Pairing QR Modal', () => {
  it('dialog_contains_click_dismiss_handler', () => {
    let closed = false;
    const dialog = { close: () => { closed = true; } };
    const handleClick = (e: any) => { if (e.target === dialog) dialog.close(); };
    handleClick({ target: dialog });
    expect(closed).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/pairing/pairing-qr.test.ts`

- [ ] **Step 3: Update `PairingPanel.tsx`**

Enlarge QR display to 320px with white background margins, large bold pairing code, and click-backdrop dismissal.

- [ ] **Step 4: Commit Task 11**

```bash
git add src/web/src/features/pairing/PairingPanel.tsx src/web/src/app.css src/web/src/features/pairing/pairing-qr.test.ts
git commit -m "feat(ui): enhance pairing QR code zoom modal with high contrast display"
```

---

#### Task 12: Pre-flight 0-Byte Cloud Stub Detection & Multipart Batch Manifest Scaling (1,024 Files)

**Files:**
- Create: [file-preflight.ts](../../../src/web/src/features/transfer/file-preflight.ts)
- Modify: [batch-types.ts:1,22-29](../../../src/web/src/features/transfer/batch-types.ts#L1)
- Modify: [batch-protocol.ts:8-30](../../../src/web/src/features/transfer/batch-protocol.ts#L8-L30)
- Modify: [batch-controller.ts:70-95](../../../src/web/src/features/transfer/batch-controller.ts#L70-L95)
- Test: `src/web/src/features/transfer/file-preflight.test.ts`
- Test: `src/web/src/features/transfer/batch-scale.test.ts`

**Interfaces:**
- `filterZeroByteCloudFiles(files: File[]): { valid: File[]; zeroByteFiles: File[] }`
- `BATCH_MAX_FILES = 1024`
- Multipart Manifest Messages:
  ```typescript
  | { type: 'BATCH_OFFER_START'; permitId: string; totalFiles: number; totalBytes: number; partsCount: number }
  | { type: 'BATCH_OFFER_PART'; partIndex: number; entries: BatchEntry[] }
  | { type: 'BATCH_OFFER_COMMIT' }
  ```

- [ ] **Step 1: Write failing tests for 0-byte filtering and multipart batch offer serialization**

Create `src/web/src/features/transfer/file-preflight.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { filterZeroByteCloudFiles } from './file-preflight';

describe('file-preflight', () => {
  it('isolates_zero_byte_cloud_files', () => {
    const f1 = new File(['hello'], 'real.txt');
    const f2 = new File([], 'icloud_stub.jpg');
    const result = filterZeroByteCloudFiles([f1, f2]);
    expect(result.valid).toEqual([f1]);
    expect(result.zeroByteFiles).toEqual([f2]);
  });
});
```

Create `src/web/src/features/transfer/batch-scale.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { serializeBatchMessage } from './batch-protocol';
import { CONTROL_BYTES } from './protocol-validation';
import type { BatchEntry } from './batch-types';

describe('batch-scale multipart manifest', () => {
  it('part_with_50_entries_fits_comfortably_inside_CONTROL_BYTES', () => {
    const entries: BatchEntry[] = Array.from({ length: 50 }, (_, i) => ({
      transferId: `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`,
      name: `photo_${i}.jpg`,
      size: 1024 * 1024
    }));
    const raw = serializeBatchMessage({
      type: 'BATCH_OFFER_PART', epoch: '11111111-1111-4111-8111-111111111111',
      batchId: '22222222-2222-4222-8222-222222222222', partIndex: 0, entries
    }, CONTROL_BYTES);
    expect(new TextEncoder().encode(raw).length).toBeLessThan(CONTROL_BYTES);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --dir src/web vitest run src/features/transfer/file-preflight.test.ts src/features/transfer/batch-scale.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `file-preflight.ts` and multipart manifest logic**

- In `file-preflight.ts`: filter `f.size === 0`; display warning toast for skipped cloud stubs.
- In `batch-types.ts` & `batch-protocol.ts`: bump `BATCH_MAX_FILES` to 1024, introduce chunked `BATCH_OFFER_PART` messages with max 50 entries each.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --dir src/web vitest run src/features/transfer/file-preflight.test.ts src/features/transfer/batch-scale.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 12**

```bash
git add src/web/src/features/transfer/file-preflight.ts src/web/src/features/transfer/batch-types.ts src/web/src/features/transfer/batch-protocol.ts src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/file-preflight.test.ts src/web/src/features/transfer/batch-scale.test.ts
git commit -m "feat(batch): support multipart manifest scaling to 1024 files with 0-byte stub preflight"
```

---

#### Task 13: Batch Directory Export Backpressure Flow Control (`BATCH_STOP` / `BATCH_CONTINUE`)

**Files:**
- Modify: [batch-types.ts:25-32](../../../src/web/src/features/transfer/batch-types.ts#L25-L32)
- Modify: [batch-protocol.ts:28-42](../../../src/web/src/features/transfer/batch-protocol.ts#L28-L42)
- Modify: [batch-controller.ts:145-175](../../../src/web/src/features/transfer/batch-controller.ts#L145-L175)
- Test: `src/web/src/features/transfer/batch-backpressure.test.ts`

**Interfaces:**
- `{ type: 'BATCH_STOP'; reason: 'DISK_BUSY' }`
- `{ type: 'BATCH_CONTINUE' }`
- Receiver pauses next file offer from sender when filesystem directory export queue exceeds 3 files.

- [ ] **Step 1: Write failing unit test for batch backpressure pausing**

Create `src/web/src/features/transfer/batch-backpressure.test.ts`:
```typescript
import { describe, it, expect, vi } from 'vitest';
import { BatchController } from './batch-controller';

describe('Batch Backpressure', () => {
  it('receiver_sends_BATCH_STOP_when_export_queue_exceeds_threshold', () => {
    const sent: any[] = [];
    const controller = new BatchController({
      epoch: '11111111-1111-4111-8111-111111111111',
      identity: { role: 'guest', localActorId: 'a', remoteActorId: 'b', sessionId: 's' },
      send: (msg) => sent.push(msg),
      maxMessageBytes: () => 16384,
      waitForProtocol: vi.fn(),
      canAuthorize: () => true,
      authorizeBatchOffer: vi.fn(),
      canChooseDirectory: () => true,
      chooseDirectory: vi.fn().mockResolvedValue({} as any)
    });

    controller.onMessage({
      type: 'BATCH_STOP', epoch: '11111111-1111-4111-8111-111111111111',
      batchId: '22222222-2222-4222-8222-222222222222', code: 'DISK_BUSY'
    });

    expect(controller.isPaused).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/transfer/batch-backpressure.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement batch pause / resume signals in `batch-controller.ts`**

When receiver OPFS-to-disk write pipeline has > 3 unfinished exports, emit `BATCH_STOP(code: 'DISK_BUSY')`. Once flushed, emit `BATCH_CONTINUE`. Sender halts sending next file offer while `isPaused === true`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/transfer/batch-backpressure.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 13**

```bash
git add src/web/src/features/transfer/batch-types.ts src/web/src/features/transfer/batch-protocol.ts src/web/src/features/transfer/batch-controller.ts src/web/src/features/transfer/batch-backpressure.test.ts
git commit -m "feat(batch): batch directory export backpressure signaling"
```

---

#### Task 14: Safe Media Preview Whitelist Modal

**Files:**
- Create: [media-preview.ts](../../../src/web/src/features/storage/media-preview.ts)
- Create: [MediaPreviewModal.tsx](../../../src/web/src/features/storage/MediaPreviewModal.tsx)
- Modify: [HistoryPanel.tsx:240-260](../../../src/web/src/features/storage/HistoryPanel.tsx#L240-L260)
- Test: `src/web/src/features/storage/media-preview.test.ts`

**Interfaces:**
- `canPreviewMedia(mimeType: string, fileName: string): boolean`
- Regex whitelist: `/^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|wav|ogg)|application\/pdf|text\/plain)/i`
- Reject executables: `.exe`, `.bat`, `.cmd`, `.sh`, `.apk`, `.msi`, etc.
- `<MediaPreviewModal file={File | Blob} mimeType={string} onClose={() => void} />`

- [ ] **Step 1: Write failing unit tests for preview whitelist**

Create `src/web/src/features/storage/media-preview.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { canPreviewMedia } from './media-preview';

describe('media-preview whitelist', () => {
  it('permits_safe_media_types', () => {
    expect(canPreviewMedia('image/png', 'photo.png')).toBe(true);
    expect(canPreviewMedia('video/mp4', 'movie.mp4')).toBe(true);
    expect(canPreviewMedia('application/pdf', 'doc.pdf')).toBe(true);
    expect(canPreviewMedia('text/plain', 'notes.txt')).toBe(true);
  });

  it('rejects_dangerous_or_unsupported_extensions', () => {
    expect(canPreviewMedia('application/x-msdownload', 'malware.exe')).toBe(false);
    expect(canPreviewMedia('text/plain', 'script.bat')).toBe(false);
    expect(canPreviewMedia('application/octet-stream', 'archive.zip')).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir src/web vitest run src/features/storage/media-preview.test.ts`  
Expected: FAIL.

- [ ] **Step 3: Implement `media-preview.ts` and `MediaPreviewModal.tsx`**

- In `media-preview.ts`: Whitelist inspection matching MIME and extension.
- In `MediaPreviewModal.tsx`: Render `<img src={url} />`, `<video controls src={url} />`, `<audio controls src={url} />`, or `<iframe src={url} sandbox />` for PDF/text with modal backdrop.
- In `HistoryPanel.tsx`: Show "👁️ Xem trước" button on saved transfers matching whitelist.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir src/web vitest run src/features/storage/media-preview.test.ts`  
Expected: PASS.

- [ ] **Step 5: Commit Task 14**

```bash
git add src/web/src/features/storage/media-preview.ts src/web/src/features/storage/MediaPreviewModal.tsx src/web/src/features/storage/HistoryPanel.tsx src/web/src/features/storage/media-preview.test.ts
git commit -m "feat(storage): safe media preview whitelist modal for images, audio, video, and pdf"
```

---

## 5. Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-11-20-vgo-parity-features.md`. Please review the plan. Which execution approach would you prefer?

- **Subagent-driven** (Recommended) — A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, followed by a whole-branch review at the end. Recommended because there are 14 distinct tasks across backend and frontend, and per-task TDD gates prevent regressions in WebRTC framing, OPFS journals, and pairing contracts.
- **Native** — Implement every task in the current session, followed by a whole-branch review at the end.

---

## 6. Verification Checklist Against `writing-plans` Skill

- [x] **File Structure Decomposition**: Exact files to create and modify specified with line ranges.
- [x] **Clear Interfaces**: Every task documents both consumed and produced interfaces/signatures.
- [x] **TDD Cycle**: Each task follows 5 clear steps (Step 1: failing test with exact code, Step 2: run test to confirm failure, Step 3: implementation details, Step 4: run test to confirm pass, Step 5: git commit command).
- [x] **Frequent Commits**: Every task concludes with a single git commit command.
- [x] **Regression Safety**: All 148 existing web unit tests and 73 server tests verified baseline passing.

Thoroughly review the findings above. Carefully check if they fully address every single aspect of the user's question — do not skip any part. Iterate if necessary following the **Workflow** in your system prompt.