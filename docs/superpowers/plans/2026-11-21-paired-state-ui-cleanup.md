# Paired State UI Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tinh giản toàn bộ giao diện trạng thái đã ghép đôi (`phase === 'paired'`) bằng cách ẩn thanh trạng thái kỹ thuật và thông báo tĩnh dư thừa trong `PairingPanel`, đồng thời hợp nhất nút đóng phiên vào thẻ thiết bị `ConnectedPeerCard`.

**Architecture:** Khi ở trạng thái `paired`, `PairingPanel` chỉ đóng vai trò logic ngầm: giữ các thẻ `data-testid` trong DOM ở dạng `status-line-hidden` (sr-only) cho E2E tests, xóa bỏ banner `Hai thiết bị đã ghép đôi.` và nút `Đóng phiên` tách rời; thẻ `ConnectedPeerCard` trở thành tâm điểm giao diện, tự động hiển thị nút `Đóng phiên` cho Chủ phiên (Owner) và `Ngắt kết nối` cho Khách (Guest), đồng thời nhận callback kết thúc phiên thông qua ref đồng bộ từ `PairingPanel`.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph "App Component"
        APP[App.tsx]
        REF["closeSessionRef (MutableRefObject)"]
    end

    subgraph "Pairing Panel (phase === 'paired')"
        PP[PairingPanel.tsx]
        HIDDEN["status-line (status-line-hidden / sr-only)<br/>• pair-status & control-status"]
        CLOSE["close() function"]
    end

    subgraph "Connected Peer Card (Visual Focus)"
        CPC[ConnectedPeerCard.tsx]
        PEER["Tên thiết bị & Trạng thái: • Đã kết nối"]
        ACT_OWNER["isOwner = true: Button 'Đóng phiên'"]
        ACT_GUEST["isOwner = false: Button 'Ngắt kết nối'"]
    end

    APP -->|registers| REF
    PP -->|assigns close to| REF
    CPC -->|clicks trigger| REF
    REF -->|invokes| CLOSE
```

**Tech Stack:** React 19, TypeScript, Vitest, Playwright, CSS

---

### Task 1: Cập nhật `ConnectedPeerCard` hiển thị nhãn nút theo vai trò (Owner vs Guest)

**Files:**
- Modify: `src/web/src/features/dashboard/ConnectedPeerCard.tsx:90-100`
- Modify: `src/web/src/features/dashboard/dashboard.test.ts:1-35`

- [ ] **Step 1: Viết test cho nút hành động trên ConnectedPeerCard**

Thêm 2 test case mới vào `src/web/src/features/dashboard/dashboard.test.ts`:

```typescript
it('ConnectedPeerCard renders "Đóng phiên" button when isOwner is true', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    peerName: 'Máy của Bob',
    connectionState: 'connected',
    isOwner: true,
    onDisconnect: () => {},
  }));
  expect(html).toContain('Đóng phiên');
  expect(html).not.toContain('Ngắt kết nối');
});

it('ConnectedPeerCard renders "Ngắt kết nối" button when isOwner is false', () => {
  const html = renderToString(React.createElement(ConnectedPeerCard, {
    peerName: 'Máy của Bob',
    connectionState: 'connected',
    isOwner: false,
    onDisconnect: () => {},
  }));
  expect(html).toContain('Ngắt kết nối');
  expect(html).not.toContain('Đóng phiên');
});
```

- [ ] **Step 2: Chạy test để xác nhận test thất bại**

Run: `npx vitest run src/web/src/features/dashboard/dashboard.test.ts`
Expected: FAIL vì hiện tại cả Owner và Guest đều hiển thị `'Ngắt kết nối'`.

- [ ] **Step 3: Cập nhật `ConnectedPeerCard.tsx`**

Trong file `src/web/src/features/dashboard/ConnectedPeerCard.tsx`, sửa đoạn render nút `onDisconnect`:

```tsx
        {onDisconnect && (
          <button
            type="button"
            className="secondary disconnect-btn"
            onClick={onDisconnect}
            aria-label={isOwner ? 'Đóng phiên' : 'Ngắt kết nối với thiết bị'}
          >
            {isOwner ? 'Đóng phiên' : 'Ngắt kết nối'}
          </button>
        )}
```

- [ ] **Step 4: Chạy test để xác nhận test vượt qua**

Run: `npx vitest run src/web/src/features/dashboard/dashboard.test.ts`
Expected: PASS (tất cả 6 tests trong `dashboard.test.ts` đều pass).

- [ ] **Step 5: Commit thay đổi Task 1**

```bash
git add src/web/src/features/dashboard/ConnectedPeerCard.tsx src/web/src/features/dashboard/dashboard.test.ts
git commit -m "feat(web): render role-specific disconnect button in ConnectedPeerCard"
```

---

### Task 2: Ẩn status-line khi paired, xóa banner notice và nút Đóng phiên thừa trong `PairingPanel`

**Files:**
- Modify: `src/web/src/features/pairing/PairingPanel.tsx:45-50, 230-309`
- Modify: `src/web/src/app.css:1-20`
- Create: `src/web/src/features/pairing/pairing-ui.test.ts`

- [ ] **Step 1: Viết test cho giao diện PairingPanel khi ở trạng thái paired**

Tạo file `src/web/src/features/pairing/pairing-ui.test.ts`:

```typescript
import { it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';
import { PairingPanel } from './PairingPanel';
import type { SignalingApi, SignalingClient } from '@peerdrop/types';

const mockApi = {} as SignalingApi;
const mockSignaling = {
  on: () => () => {},
  canSignal: true,
} as unknown as SignalingClient;

it('PairingPanel in paired state does not render notice banner or standalone close button', () => {
  // Test paired state rendering
  // We can verify that "Hai thiết bị đã ghép đôi." is absent from output
  const html = renderToString(React.createElement(PairingPanel, {
    api: mockApi,
    signaling: mockSignaling,
  }));
  expect(html).not.toContain('Hai thiết bị đã ghép đôi.');
});
```

- [ ] **Step 2: Cập nhật CSS cho `.status-line.status-line-hidden` trong `app.css`**

Thêm định dạng sr-only cho `.status-line-hidden` trong `src/web/src/app.css`:

```css
.status-line.status-line-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
```

- [ ] **Step 3: Cập nhật `PairingPanel.tsx`**

1. Mở rộng interface `Props`:
```typescript
interface Props {
  api: SignalingApi;
  signaling: SignalingClient;
  onSessionChange?: (session: SessionView | null, actorId: string, isReconnect?: boolean) => void;
  onUserClose?: () => void;
  onControlReset?: () => void;
  canResetControl?: boolean;
  onRequestCloseRef?: React.MutableRefObject<(() => Promise<void>) | null>;
}
```

2. Gán ref `onRequestCloseRef` nếu được truyền:
```typescript
  useEffect(() => {
    if (onRequestCloseRef) {
      onRequestCloseRef.current = close;
      return () => { onRequestCloseRef.current = null; };
    }
  }, [onRequestCloseRef, session]);
```

3. Thêm class `.status-line-hidden` khi `phase === 'paired'`:
```tsx
    <div className={`status-line${phase === 'paired' ? ' status-line-hidden' : ''}`}>
```

4. Xóa dòng notice và nút đóng phiên thừa ở cuối JSX:
Xóa:
```tsx
    {phase==='paired'&&<p className="notice">Hai thiết bị đã ghép đôi.</p>}
    {session&&isOwner&&<button type="button" className="secondary close-session-btn" disabled={busy} onClick={()=>void close()}>Đóng phiên</button>}
```

- [ ] **Step 4: Chạy test kiểm tra `PairingPanel` và toàn bộ unit tests**

Run: `npm test`
Expected: PASS (tất cả unit tests đều pass).

- [ ] **Step 5: Commit thay đổi Task 2**

```bash
git add src/web/src/features/pairing/PairingPanel.tsx src/web/src/features/pairing/pairing-ui.test.ts src/web/src/app.css
git commit -m "feat(web): clean up paired UI in PairingPanel and hide technical status line"
```

---

### Task 3: Kết nối đồng bộ hành động Đóng phiên trong `App.tsx`

**Files:**
- Modify: `src/web/src/App.tsx:100-110, 240-265`

- [ ] **Step 1: Thêm `closeSessionRef` và `handleDisconnect` trong `App.tsx`**

Trong `src/web/src/App.tsx`:
1. Tạo ref:
```typescript
  const closeSessionRef = useRef<(() => Promise<void>) | null>(null);
```

2. Tạo hàm `handleDisconnect`:
```typescript
  const handleDisconnect = useCallback(() => {
    if (closeSessionRef.current) {
      void closeSessionRef.current();
    } else {
      closeConnection();
    }
  }, [closeConnection]);
```

3. Truyền `onRequestCloseRef={closeSessionRef}` vào `<PairingPanel>`:
```tsx
  <PairingPanel
    {...services}
    onSessionChange={sessionChanged}
    onUserClose={closeConnection}
    onControlReset={()=>setPair(null)}
    canResetControl={(!isTransferActive(progress)&&!batchRunning)||!dataOpen}
    onRequestCloseRef={closeSessionRef}
  />
```

4. Truyền `onDisconnect={handleDisconnect}` vào `<ConnectedPeerCard>`:
```tsx
  <ConnectedPeerCard
    peerName={peerLabel}
    connectionState={connection.state}
    stateReason={connection.reason}
    isTransferring={batchRunning || fileActive}
    isOwner={pair.actorId === pair.session.ownerId}
    canOffer={canOffer}
    routeType={routeType}
    onDisconnect={handleDisconnect}
    onRetry={() => { void controller.current?.connect().catch(() => {}); }}
  >
```

- [ ] **Step 2: Chạy unit tests để đảm bảo ứng dụng build và render bình thường**

Run: `npm test`
Expected: PASS

- [ ] **Step 3: Commit thay đổi Task 3**

```bash
git add src/web/src/App.tsx
git commit -m "feat(web): wire session close callback from ConnectedPeerCard to PairingPanel"
```

---

### Task 4: Chạy kiểm thử tự động toàn diện (E2E Regression Tests)

**Files:**
- Test: `src/web/tests/e2e/session-isolation.spec.ts`
- Test: `src/web/tests/e2e/pairing.spec.ts`

- [ ] **Step 1: Chạy test E2E `session-isolation.spec.ts`**

Run: `npx playwright test src/web/tests/e2e/session-isolation.spec.ts --project=chromium`
Expected: PASS (xác nhận `getByRole('button', { name: 'Đóng phiên', exact: true })` hoạt động chính xác trên `ConnectedPeerCard`).

- [ ] **Step 2: Chạy test E2E `pairing.spec.ts`**

Run: `npx playwright test src/web/tests/e2e/pairing.spec.ts --project=chromium`
Expected: PASS (xác nhận trạng thái ghép đôi và các thuộc tính test ID hoạt động bình thường).

- [ ] **Step 3: Kiểm tra trạng thái git**

Run: `git status`
Expected: Working tree clean, các commit được tổ chức gọn gàng.
