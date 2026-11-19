# Design Document: Session Reconnect, Auto-cleanup, and Modern Themed UI

- **Date:** 2026-11-19
- **Status:** Approved / Ready for Implementation
- **Author:** Antigravity & User

---

## 1. Intent & The Why

PeerDrop currently functions as an ephemeral P2P file transfer application over WebRTC. However, the user experience has three friction points:
1. **Fragile Pairing Lifecycle:** If a user accidentally or intentionally refreshes the browser (F5), the local React state and RTCPeerConnection are lost, forcing users to re-scan QR codes or re-type 5-character invitation codes even though the session is still active on the server.
2. **Manual Storage Cleanup Overhead:** Received files remain in Origin Private File System (OPFS) and IndexedDB even after being saved/downloaded to disk. Users are required to manually click "Xác nhận đã lưu" and "Xóa dữ liệu trong trình duyệt", causing confusion and wasted disk space.
3. **Outdated / Utilitarian UI:** The current interface displays technical debugging details (e.g. durable offsets, journal commitment), lacks visual hierarchy, and does not support Dark Mode.

This project upgrades PeerDrop into a sleek, resilient, and user-friendly file transfer application (LocalSend/AirDrop quality) that seamlessly recovers from page reloads, cleans up temporary storage in the background, and provides a polished Light/Dark dashboard.

---

## 2. Goals, Non-Goals, and Anti-Goals

### 2.1. Goals
- **Seamless Session Reconnection:** Upon page refresh, if an actor has an unexpired paired session on the server, the client automatically re-attaches to the session and re-negotiates the WebRTC DataChannel without re-pairing.
- **Graceful Reconnection UI:** During the reload/renegotiation window (up to 60 seconds), the opposing peer displays a pulsing *"Đang chờ kết nối lại..."* badge instead of aborting the session.
- **Background Storage Cleanup:** Once a received file is verified and successfully written to disk (via File System Access API or browser download trigger), temporary storage in OPFS/IndexedDB is automatically discarded in the background without user confirmation dialogs.
- **Modern Dashboard UI:** Implement the agreed "LocalSend-style Dashboard" with 3 distinct areas:
  - Connected Peer Card (device icon, friendly name, inline rename, live connection status).
  - Modern Drag & Drop Zone (files and folder selection buttons, dashed hover effect).
  - Transfer Activity Feed (progress bars, speed in MB/s, ETA, cancel/pause, clean status tags).
- **First-class Light & Dark Mode:** Support OS-level theme detection with manual override toggle (`light` / `dark` / `system`).

### 2.2. Non-Goals
- Multi-party mesh transfers (the core architecture remains strict 1-to-1 P2P).
- Persistent accounts or user login (identity remains bound to secure, rotating actor cookies).
- Cloud relay or server-side file buffering (zero file bytes touch the server).

### 2.3. Anti-Goals
- Do not store session IDs, credentials, or encryption keys in `localStorage` (violates security boundary).
- Do not silently delete files before disk write completion is verified (avoids data loss).
- Do not introduce heavy UI frameworks or external component libraries (keep bundle lightweight using existing React + pure CSS variables).

---

## 3. Constraints

- **Security & Origin Model:** Must strictly preserve existing CSRF protection (`X-CSRF-TOKEN`), SameSite cookies, and `PublicOrigin` allowlists.
- **Browser Capability Matrix:** Must run cleanly on Chromium (Desktop & Android), WebKit (Safari Desktop & iOS), and Firefox without requiring proprietary APIs.
- **Automated Verification:** Must pass the full automated test pyramid (`scripts/Test-Local.ps1 -Layer All` and `scripts/Test-Compose.ps1`).

---

## 4. Evaluated Approaches & Selection

### Approach 1: Server Single Source of Truth for Sessions + Background Storage Discard + CSS Variable Theming (Selected)
- **Session Reconnect:** Server exposes `GET /api/sessions/current` matching the authenticated `actorId`. On mount, frontend queries this endpoint. If active, frontend observes the SignalR session and initiates `BeginAttempt`. The opposing peer enters a 60s `reconnecting` grace period.
- **Auto-cleanup:** In `exportVerifiedFile`, immediately after destination stream close (`writable.close()`) or blob URL download invocation, call `storage.discard(id)` in the background. Remove obsolete manual confirmation buttons from UI.
- **UI & Theme:** Implement CSS custom properties (`--pd-*`) scoped under `[data-theme="light"]` and `[data-theme="dark"]`. Build dedicated components for Peer Card, Dropzone, and Transfer Feed.
- **Trade-offs:** Requires one new backend endpoint and careful WebRTC renegotiation handling, but ensures bulletproof synchronization and strict security compliance.

### Approach 2: Client-side Session Caching in LocalStorage
- **Session Reconnect:** Frontend stores `sessionId` in `localStorage` and joins SignalR directly on reload.
- **Trade-offs:** Prone to stale state desynchronization if the session was closed while the browser was offline; violates the security principle of keeping session state out of unencrypted client storage.

**Decision:** Approach 1 was selected.

---

## 5. Detailed Technical Specifications

### 5.1. Backend API & Domain Model
1. **`SessionRegistry` Enhancement:**
   - Add method: `public SessionView? FindActive(Guid actorId)`
   - Iterates through active `sessions` (with lock and sweep): returns the `SessionView` if `actorId == entry.View.OwnerId || actorId == entry.View.GuestId` and `entry.View.State == "paired"`.
2. **`SessionEndpoints`:**
   - Add route: `group.MapGet("/sessions/current", (HttpContext context, SessionRegistry registry) => ...)`
   - Returns 200 with `{ session = view }` if found; 404 `{ error = "NO_ACTIVE_SESSION" }` if none exists.
3. **SignalR Signaling Hub & Asymmetric Renegotiation (Builder Call):**
   - Keep existing asymmetric WebRTC role model: Owner always creates the SDP Offer.
   - When Guest reloads and calls `observe(sessionId)`, the server emits `PeerReconnected` to the Owner. The Owner then calls `BeginAttempt(sessionId)` to generate the SDP Offer.
   - If the Owner reloads, Owner initiates `BeginAttempt(sessionId)` once the Guest is observed online.

### 5.2. Frontend Session Reconnection Flow
1. **On App Mount (`App.tsx` / `PairingPanel.tsx`):**
   - Check `api.getCurrentSession()`.
   - If found:
     - Set session state to `paired`.
     - Connect to SignalR hub and call `signaling.observe(session.sessionId)`.
     - If Owner: initiate `BeginAttempt`. If Guest: wait for Owner's offer.
2. **Opposing Peer Handling & Active Transfer Lifecycle (Builder Call):**
   - On WebRTC DataChannel `close` or ICE `disconnected`, if signaling connection is still alive, enter `reconnecting` phase for up to 60s.
   - Display yellow badge *"Đang chờ kết nối lại... (Xs)"*.
   - In-flight transfers interrupted by reload are cancelled safely, retaining partial blocks in OPFS.
   - The interrupted file appears in the Recovery list so the user can continue (resume) once WebRTC is reconnected.
   - When new SDP offer/answer arrives, WebRTC connects, phase resets to `paired` (green badge).
   - If 60s passes without recovery, reset to `closed` / initial pairing screen.

### 5.3. Storage Auto-cleanup Pipeline & Browser Capability Handling
1. **`export.ts` Refactoring:**
   - For Chromium Desktop (File System Access API supported):
     When `exportVerifiedFile` successfully finishes writing directly to disk (`writable.close()`), immediately execute `storage.discard(id)` in the background. Zero user intervention needed.
   - For Non-Chromium (Safari Desktop/iOS, Firefox via `<a download>` blob):
     Because the web platform provides no completion event for blob downloads, discard is scheduled automatically in the background after a 60-second safety window or upon session close / `pagehide`. Zero user intervention or manual confirmation buttons are required on any browser.
2. **Transfer History Lifecycle (Builder Call):**
   - Completed items in `TransferFeed` are ephemeral React state for the current active session. Once discarded from OPFS, temporary files leave no persistent clutter on the device.

### 5.4. Modern UI & Theme Architecture
1. **Theme Tokens (`App.css`):**
   - Define `--pd-bg-page`, `--pd-bg-card`, `--pd-bg-inset`, `--pd-border`, `--pd-text-main`, `--pd-text-muted`, `--pd-accent`, `--pd-success`, `--pd-warning`, `--pd-danger`.
   - Root attribute: `html[data-theme="light"]` and `html[data-theme="dark"]`.
   - Persist user preference (`light` / `dark` / `system`) in `localStorage` (theme preference only, non-sensitive).
2. **Device Label (Builder Call):**
   - Editing the local device name saves to `localStorage` and updates future session invitations without needing mid-session live protocol renegotiation.
3. **Component Structure & Test Contract Preservation (Builder Call):**
   - Retain all existing test IDs (`[data-testid="send-batch"]`, `[data-testid="batch-progress"]`, consent buttons, and recovery list) within the new 3-area Dashboard layout to ensure 100% test pass rate across the 337+ automated test suite.
   - `Header`: PeerDrop logo, P2P status pill, My Device badge, Theme toggle button.
   - `ConnectedPeerCard`: Peer avatar, peer name, status badge (Connected / Reconnecting / Transferring), Disconnect button.
   - `DropZone`: Big interactive drop target with dashed animation, "Chọn Files", "Chọn Thư mục".
   - `TransferFeed`: Active transfer card with gradient progress bar, metrics (Speed MB/s, ETA, transferred/total bytes), Pause/Resume/Cancel buttons, and Completed items list.

---

## 6. Verification and Testing Plan

1. **Backend Unit & Integration Tests:**
   - Unit test `SessionRegistry.FindActive`: verify correct session returned for both owner and guest; verify null after session close/expiry.
   - Integration test `GET /api/sessions/current`: verify 200 with session for authenticated actor; 404 when no session exists.
2. **Frontend Storage & Export Tests:**
   - Update `export.test.ts` to assert that `storage.discard` is called automatically upon export completion without manual confirmation.
3. **E2E & Reconnection Tests:**
   - Test reload scenario: two peers paired -> peer 1 reloads page -> peer 2 shows reconnecting -> peer 1 re-establishes WebRTC -> transfer succeeds.
4. **Theme Verification:**
   - Verify all elements render with high contrast and correct colors in both Light and Dark modes.
5. **Full Gates:**
   - Run `scripts/Test-Local.ps1 -Layer All` (all 337+ tests must pass).
   - Run `scripts/Test-Compose.ps1` across HTTP, HTTPS, and LAN.
