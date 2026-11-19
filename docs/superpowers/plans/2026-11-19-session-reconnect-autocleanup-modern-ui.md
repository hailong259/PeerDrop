# Session Reconnect, Auto-cleanup, and Modern Themed UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable automatic session and WebRTC reconnection on page reload, zero-click background storage cleanup upon save, and a modern LocalSend-style Dashboard with full Light/Dark mode.

**Architecture:** The server acts as single source of truth for active sessions via `GET /api/sessions/current`, enabling reloaded peers to re-attach and renegotiate asymmetric WebRTC connections while the remote peer displays a 60-second reconnecting grace state. Client-side storage discards OPFS payloads automatically upon verified disk write or after a safety window on non-Chromium browsers. The UI is refactored into a 3-area Dashboard layout powered by CSS theme variables.

**Tech Stack:** ASP.NET Core 10, SignalR, React 19, TypeScript, WebRTC DataChannel, Origin Private File System (OPFS), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-19-session-reconnect-autocleanup-modern-ui-design.md`

## Global Constraints

- Must maintain ASP.NET Core cookie authentication (`peerdrop-actor` / `__Host-peerdrop-actor`) and CSRF validation (`X-CSRF-TOKEN`).
- Zero unencrypted session credentials, tokens, or encryption keys in `localStorage`.
- No server-side file buffering or relaying; all file transfers remain strict direct P2P.
- Preserve all existing automated test IDs (`[data-testid="send-batch"]`, `[data-testid="batch-progress"]`, consent modal controls, recovery drawer) to keep existing 337 tests green.
- Both `scripts/Test-Local.ps1 -Layer All` and `scripts/Test-Compose.ps1` must pass without regressions.

## Review Focus

1. **Guest F5 Glare / Stale Attempt:** When Guest reloads and asks for a new attempt, Owner must cancel any stale attempt before generating the fresh SDP offer.
2. **Reload During Active Batch Transfer:** Interrupted files must safely halt and register in the Recovery Drawer with exact durable offset without file corruption.
3. **Safari / Firefox Blob Revocation:** Do not revoke blob URLs or discard OPFS payload immediately after download link click on non-Chromium browsers; retain for 60s to prevent download truncation.
4. **Theme Flicker on Load:** App must apply saved theme (`light` or `dark`) synchronously on mount before initial render to prevent white flash in dark mode.
5. **Session Expiry During Reconnection:** If 60 seconds elapse while waiting for a reloaded peer, the remaining peer must cleanly transition to disconnected state and release WebRTC resources.

---

### Task 1: Backend Session Lookup & Current Session API

**Files:**
- Modify: `src/server/Features/Sessions/SessionRegistry.cs`
- Modify: `src/server/Features/Sessions/SessionEndpoints.cs`
- Test: `tests/PeerDrop.Server.Tests/SessionRegistryTests.cs`
- Test: `tests/PeerDrop.Server.Tests/SessionEndpointsTests.cs`

**Interfaces:**
- Consumes: `SessionRegistry.Create`, `SessionRegistry.Approve`
- Produces:
  - `SessionRegistry.FindActive(Guid actorId) -> SessionView?`
  - Route: `GET /api/sessions/current` returning 200 `{ session = SessionView }` or 404 `{ error = "NO_ACTIVE_SESSION" }`

- [ ] **Step 1: Write the failing unit tests for `SessionRegistry.FindActive`**

Add tests in `tests/PeerDrop.Server.Tests/SessionRegistryTests.cs`:
- `FindActive_returns_null_when_no_sessions_exist()`
- `FindActive_returns_session_for_owner_when_paired()`
- `FindActive_returns_session_for_guest_when_paired()`
- `FindActive_returns_null_when_session_is_inviting_or_closed()`

- [ ] **Step 2: Run unit test to verify failure**

Run inside docker runner:
`powershell -File scripts/Test-Local.ps1 -Layer Unit -TestFiles tests/PeerDrop.Server.Tests/SessionRegistryTests.cs`
Expected: FAIL with "FindActive does not exist"

- [ ] **Step 3: Implement `FindActive(Guid actorId)` in `src/server/Features/Sessions/SessionRegistry.cs`**

```csharp
public SessionView? FindActive(Guid actorId)
{
    lock (gate)
    {
        Sweep();
        foreach (var entry in sessions.Values)
        {
            if (entry.View.State == "paired" && (entry.View.OwnerId == actorId || entry.View.GuestId == actorId))
            {
                return entry.View;
            }
        }
        return null;
    }
}
```

- [ ] **Step 4: Implement `GET /api/sessions/current` in `src/server/Features/Sessions/SessionEndpoints.cs`**

```csharp
group.MapGet("/sessions/current", (HttpContext context, SessionRegistry registry) =>
{
    var actorId = ActorAuthentication.ActorId(context.User);
    var active = registry.FindActive(actorId);
    if (active is null) return Results.NotFound(new { error = "NO_ACTIVE_SESSION" });
    return Results.Ok(new { session = active });
});
```

- [ ] **Step 5: Write and run integration test for `GET /api/sessions/current`**

Add test in `tests/PeerDrop.Server.Tests/SessionEndpointsTests.cs` verifying authenticated 200 response when paired and 404 when unpaired.
Run: `powershell -File scripts/Test-Local.ps1 -Layer Unit`
Expected: PASS

- [ ] **Step 6: Commit Task 1**

```bash
git add src/server/Features/Sessions/SessionRegistry.cs src/server/Features/Sessions/SessionEndpoints.cs tests/PeerDrop.Server.Tests/
git commit -m "feat(server): add FindActive and GET /api/sessions/current endpoint"
```

---

### Task 2: Signaling Peer Reconnection & Asymmetric Negotiation

**Files:**
- Modify: `src/web/src/features/pairing/session-client.ts`
- Modify: `src/web/src/features/pairing/signalr-client.ts`
- Modify: `src/web/src/features/pairing/PairingPanel.tsx`
- Test: `src/web/src/features/pairing/session-client.test.ts`

**Interfaces:**
- Consumes: `GET /api/sessions/current`, `SignalingClient.observe`, `SignalingClient.beginAttempt`
- Produces:
  - `SessionClient.getCurrentSession() -> Promise<SessionView | null>`
  - `SignalingClient` event `PeerReconnecting` with 60s countdown
  - Automatic renegotiation trigger when reload completes

- [ ] **Step 1: Write test for `SessionClient.getCurrentSession`**

In `src/web/src/features/pairing/session-client.test.ts`:
- Assert `getCurrentSession()` returns `SessionView` on 200 and `null` on 404.

- [ ] **Step 2: Run test to verify failure**

Run: `npm test -- src/web/src/features/pairing/session-client.test.ts`
Expected: FAIL (`getCurrentSession is not a function`)

- [ ] **Step 3: Implement `getCurrentSession()` in `session-client.ts`**

```typescript
async getCurrentSession(): Promise<SessionView | null> {
  try {
    const res = await this.get<{ session: SessionView }>('/api/sessions/current');
    return res.session;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
```

- [ ] **Step 4: Update `PairingPanel.tsx` for reload recovery and 60s reconnecting state**

On component mount:
- Query `api.getCurrentSession()`.
- If found:
  - Call `updateSession(session)`.
  - Connect to SignalR hub and call `signaling.observe(session.sessionId)`.
  - If Owner: initiate `signaling.beginAttempt(session.sessionId)`.
  - If Guest: signal readiness via heartbeat and wait for Owner's SDP offer.
- Handle WebRTC channel drop:
  - When DataChannel closes but SignalR is connected, set phase to `reconnecting` with 60s timer.
  - When connection re-opens, clear timer and return to `paired`.
  - If timer expires, call `onUserClose` and reset to `closed`.

- [ ] **Step 5: Run unit tests and verify**

Run: `npm test -- src/web/src/features/pairing/`
Expected: PASS

- [ ] **Step 6: Commit Task 2**

```bash
git add src/web/src/features/pairing/
git commit -m "feat(client): restore active session and handle 60s reconnecting state on reload"
```

---

### Task 3: Zero-Click Background Storage Cleanup

**Files:**
- Modify: `src/web/src/features/storage/export.ts`
- Modify: `src/web/src/features/storage/HistoryPanel.tsx`
- Test: `src/web/src/features/storage/export.test.ts`

**Interfaces:**
- Consumes: `StoragePort.discard`, `StoragePort.markSaved`
- Produces:
  - Automatic `storage.discard(id)` upon `writable.close()`
  - 60s safety timeout for blob downloads before background discard
  - Removal of manual "Confirm saved" / "Confirm delete" buttons

- [ ] **Step 1: Write test for automatic discard in `export.test.ts`**

Update `src/web/src/features/storage/export.test.ts`:
- Assert that when `exportVerifiedFile` succeeds with native writable, `storage.discard` is called without requiring `confirmSaved(..., true)`.
- Assert that blob download triggers download and schedules cleanup without leaving permanent files.

- [ ] **Step 2: Run test to verify failure**

Run: `npm test -- src/web/src/features/storage/export.test.ts`
Expected: FAIL (discard was not called automatically)

- [ ] **Step 3: Refactor `exportVerifiedFile` in `src/web/src/features/storage/export.ts`**

- In `exportVerifiedFile`:
  After `await writable.close()` succeeds:
  ```typescript
  await storage.discard(id);
  receipts(storage).delete(id);
  revoke(id);
  return { kind: 'saved' };
  ```
- For browser blob fallback (`<a>` tag download):
  ```typescript
  link.click();
  // Keep lease open for 60s safety window, then auto-discard in background
  setTimeout(() => { void storage.discard(id).catch(() => {}); revoke(id); }, 60000);
  return { kind: 'download-started' };
  ```
- Clean up `HistoryPanel.tsx` to remove manual confirmation prompts and display *"Đã lưu • Đã tự động dọn dẹp bộ nhớ tạm"*.

- [ ] **Step 4: Run tests to verify pass**

Run: `npm test -- src/web/src/features/storage/export.test.ts`
Expected: PASS

- [ ] **Step 5: Commit Task 3**

```bash
git add src/web/src/features/storage/
git commit -m "feat(storage): automate background OPFS cleanup on verified file export"
```

---

### Task 4: Modern Dashboard Layout & Component Refactoring

**Files:**
- Create: `src/web/src/features/dashboard/ConnectedPeerCard.tsx`
- Create: `src/web/src/features/dashboard/DropZone.tsx`
- Create: `src/web/src/features/dashboard/TransferFeed.tsx`
- Modify: `src/web/src/App.tsx`
- Modify: `src/web/src/features/pairing/PairingPanel.tsx`
- Test: `src/web/src/features/dashboard/dashboard.test.tsx`

**Interfaces:**
- Consumes: `SessionView`, `TransferProgress`, `BatchState`, `BatchController`
- Produces:
  - 3-area Dashboard: ConnectedPeerCard, DropZone, TransferFeed
  - Retains all required test attributes: `[data-testid="send-batch"]`, `[data-testid="batch-progress"]`, file input triggers

- [ ] **Step 1: Write component tests for `ConnectedPeerCard`, `DropZone`, and `TransferFeed`**

In `src/web/src/features/dashboard/dashboard.test.tsx`:
- Test `ConnectedPeerCard` renders peer name, avatar, and correct badge (green for paired, yellow for reconnecting).
- Test `DropZone` provides file and folder selection triggers.
- Test `TransferFeed` displays speed, ETA, and progress bar.

- [ ] **Step 2: Run test to verify failure**

Run: `npm test -- src/web/src/features/dashboard/dashboard.test.tsx`
Expected: FAIL (components do not exist)

- [ ] **Step 3: Implement Dashboard components**

1. `ConnectedPeerCard.tsx`:
   - Renders device avatar (Laptop/Phone icon), peer name, status badge, disconnect button.
2. `DropZone.tsx`:
   - Renders dashed modern drag-and-drop zone with "Chọn Files" and "Chọn Thư mục" buttons linked to existing batch selection handlers.
3. `TransferFeed.tsx`:
   - Renders active file progress bar with speed MB/s, ETA, Pause/Cancel buttons, and auto-cleanup status tag for finished transfers.
4. Update `App.tsx`:
   - Integrate the 3 dashboard components when `session?.state === 'paired'`.
   - Preserve existing batch consent modal and recovery accordion.

- [ ] **Step 4: Run component tests to verify pass**

Run: `npm test -- src/web/src/features/dashboard/`
Expected: PASS

- [ ] **Step 5: Commit Task 4**

```bash
git add src/web/src/features/dashboard/ src/web/src/App.tsx
git commit -m "feat(ui): implement modern 3-area dashboard layout"
```

---

### Task 5: Light & Dark Theme System

**Files:**
- Create: `src/web/src/styles/theme.css`
- Modify: `src/web/src/App.css`
- Modify: `src/web/src/App.tsx`
- Test: `src/web/src/features/theme/theme.test.ts`

**Interfaces:**
- Consumes: `window.matchMedia('(prefers-color-scheme: dark)')`
- Produces:
  - `html[data-theme="light"]` and `html[data-theme="dark"]` CSS variables
  - Theme toggle button in Header (Light / Dark / Auto)
  - Persists preference in `localStorage.getItem('peerdrop-theme')`

- [ ] **Step 1: Write test for Theme resolution**

In `src/web/src/features/theme/theme.test.ts`:
- Test that default follows system preference.
- Test that manual toggle switches theme and saves to `localStorage`.

- [ ] **Step 2: Implement CSS theme variables in `src/web/src/styles/theme.css`**

Define `--pd-bg-page`, `--pd-bg-card`, `--pd-bg-inset`, `--pd-border`, `--pd-border-dashed`, `--pd-text-main`, `--pd-text-muted`, `--pd-accent`, `--pd-success`, `--pd-warning`, `--pd-danger`, and `--pd-shadow` for both `light` and `dark` modes.

- [ ] **Step 3: Wire theme toggle in `App.tsx`**

- Add theme toggle button in the header.
- Apply `data-theme` attribute to `document.documentElement` on load and toggle.

- [ ] **Step 4: Run theme tests and typecheck**

Run: `npm run typecheck && npm test -- src/web/src/features/theme/`
Expected: PASS

- [ ] **Step 5: Commit Task 5**

```bash
git add src/web/src/styles/ src/web/src/App.css src/web/src/App.tsx
git commit -m "feat(ui): add full Light and Dark mode theme support"
```

---

### Task 6: E2E Reconnection Test & Full Gate Verification

**Files:**
- Create: `tests/e2e/reconnection.spec.ts`
- Modify: Existing E2E specs if selectors need adjustment

**Interfaces:**
- Consumes: Full PeerDrop application stack
- Produces: Automated verification of session recovery and zero regression across the 337+ test suite

- [ ] **Step 1: Write E2E test `reconnection.spec.ts`**

In `tests/e2e/reconnection.spec.ts`:
```typescript
test('guest_reloads_page_and_automatically_reconnects_with_owner_to_transfer_file', async ({ app }) => {
  const peers = await app.createPeers();
  await pairUi(app, peers);
  // Guest reloads
  await peers.guest.reload();
  // Owner shows reconnecting
  await expect(peers.owner.getByTestId('peer-badge')).toContainText('Đang chờ kết nối', { timeout: 10000 });
  // Automatic reconnection completes
  await expect(peers.owner.getByTestId('peer-badge')).toContainText('Đã kết nối', { timeout: 15000 });
  await expect(peers.guest.getByTestId('peer-badge')).toContainText('Đã kết nối', { timeout: 15000 });
  // Transfer succeeds after reload
  await sendFileAndVerify(peers.owner, peers.guest, fixture);
});
```

- [ ] **Step 2: Run E2E test to verify it passes**

Run: `powershell -File scripts/Test-Local.ps1 -Layer E2E -TestFiles tests/e2e/reconnection.spec.ts`
Expected: PASS

- [ ] **Step 3: Run Full Local Test Suite (All Layers)**

Run: `powershell -File scripts/Test-Local.ps1 -Layer All`
Expected: All 337+ tests PASS with 0 failed, 0 skipped.

- [ ] **Step 4: Run Docker Compose Verification**

Run: `powershell -File scripts/Test-Compose.ps1`
Expected: HTTP, HTTPS, and LAN compose modes PASS with 0 warnings.

- [ ] **Step 5: Commit Task 6**

```bash
git add tests/e2e/reconnection.spec.ts
git commit -m "test(e2e): add automated verification for reload reconnection and full test gates"
```
