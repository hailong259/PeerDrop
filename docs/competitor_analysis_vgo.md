# VGO QuickClip Pro Competitor Analysis & PeerDrop Parity Roadmap
**Document Reference:** `DOC-PEERDROP-COMP-2026-01`  
**Date:** November 19, 2026  
**Target Competitor:** VGO QuickClip Pro (`https://vgo.io.vn/clip?r=GARH8F`)  
**Target Codebase:** PeerDrop (`d:\Repos\PeerDrop`)  
**Status:** Authoritative Architectural & Feature Engineering Report  

---

## 1. Executive Summary

### 1.1 Context & Objectives
PeerDrop is a modern, high-integrity peer-to-peer (P2P) file transfer system built on ASP.NET Core 10 (minimal API and SignalR Hub) and React 19 with TypeScript, utilizing WebRTC DataChannels for direct, zero-cloud data streaming. PeerDrop's protocol was engineered with a strict integrity-first philosophy: 1 MiB chunk hashing via streaming Web Worker SHA-256, direct disk streaming to Origin Private File System (OPFS) SyncAccessHandles, and crash-resilient IndexedDB journals.

The objective of this investigation is to reverse-engineer, analyze, and benchmark the commercial competitor **VGO QuickClip Pro** (`https://vgo.io.vn/clip?r=GARH8F`), a lightweight cross-device clipboard and file sharing web application widely used across mobile phones and personal computers. This document provides an exhaustive breakdown of VGO's user experience workflows, network signaling protocols, WebRTC DataChannel streaming engine, flow control mechanisms, mobile hardware optimizations, and session persistence models. Building upon this analysis, it presents a side-by-side capability matrix, evaluates PeerDrop's architectural gaps, and delivers an actionable, prioritized engineering roadmap to bring PeerDrop to complete feature parity while retaining its cryptographic integrity advantages.

### 1.2 Core Architectural Paradigms
Both platforms adopt a **Hybrid P2P Architecture** consisting of two distinct operational planes:
1. **Control / Signaling Plane**: Centralized WebSocket connection managed by an ASP.NET SignalR Hub, responsible for room allocation, presence notifications, Session Description Protocol (SDP) offer/answer exchanges, and ICE candidate negotiation.
2. **Data Plane**: Decentralized, bidirectional WebRTC DataChannels (`RTCDataChannel`) encrypted via Datagram Transport Layer Security (DTLS) and multiplexed over the Stream Control Transmission Protocol (SCTP). Payloads travel directly between peer endpoints without traversing or residing on intermediate application servers.

```
       ┌─────────────────────────────────────────────────────────────┐
       │                  SIGNALING / CONTROL PLANE                  │
       │     (ASP.NET Core SignalR Hub - Ephemeral Coordination)     │
       └──────────────┬───────────────────────────────┬──────────────┘
                      │                               │
            SDP / ICE │ SignalR             SignalR   │ SDP / ICE
           Negotiation│ WebSockets          WebSockets│ Negotiation
                      ▼                               ▼
               ┌──────────────┐               ┌──────────────┐
               │    PEER A    │◄═════════════►│    PEER B    │
               │ (Sender / Rx)│  WebRTC SCTP  │ (Receiver/Tx)│
               └──────────────┘  DataChannel  └──────────────┘
                                (DTLS Encrypted)
                      ▲                               ▲
                      │         DATA PLANE            │
                      └───────────────┬───────────────┘
                                      │
                         Fallback if Symmetric NAT:
                         Coturn TURN Relay Server
                         (Ephemeral Token / 300MB Cap)
```

### 1.3 Key Comparative Strengths
- **VGO QuickClip Pro Strengths**:
  - **Frictionless Onboarding**: Symmetrical 6-character room codes (`?r=GARH8F`) with zero owner approval modal; scanning a QR code or entering the URL immediately binds peers into an active 2-way channel.
  - **Text & Clipboard Sharing**: Native support for transferring text snippets, OTP codes, and clipboard payloads up to 6,000,000 characters with automatic chunking, UTF-16 surrogate safety, 120ms haptic feedback, and 1-click clipboard copying.
  - **Mobile Platform Adaptations**: Screen Wake Lock API (`navigator.wakeLock`) prevents OS sleep; in-app browser detection (Zalo, Facebook, Instagram) alerts users to switch to system browsers; automatic `.transferring` CSS class pauses GPU backdrop filters and animations during active I/O.
  - **High-Capacity Batch Transfers**: Handles batches up to 10,000 files with 0-byte cloud file detection, dual-engine storage (Chromium File System Access API vs 500MB RAM-warned Blob fallback), and dynamic Coturn TURN relay failover with an automated 300MB traffic ceiling.
- **PeerDrop Existing Strengths**:
  - **Cryptographic File Integrity**: Upfront file hashing and per-block (1 MiB) incremental SHA-256 verification using `@noble/hashes` inside dedicated Web Workers.
  - **Storage Durability & Crash Recovery**: Direct zero-copy writes to OPFS `FileSystemSyncAccessHandle` backed by durable IndexedDB journals, enabling block-level pause/resume and post-crash recovery across browser restarts.
  - **Security & Authorization**: Ephemeral anonymous actor tokens (`__Host-peerdrop`, or `peerdrop-http` on non-HTTPS origins), strict Origin/CSRF validation, single-use 10-second transfer authorization permits (`TransferPermit`, `BatchOfferPermit`), and visual 6-character hex verification reference (derived from 3 random bytes, e.g. `A7B2C1`).

---

## 2. Competitor Workflow & User Experience Analysis (`https://vgo.io.vn/clip?r=GARH8F`)

### 2.1 Layout, Responsive Behavior & Visual Design
VGO QuickClip Pro presents a single-page responsive interface styled with Tailwind CSS, utilizing a dark theme (`bg-slate-950 text-slate-100`) accompanied by fixed blurred radial gradients (`pointer-events-none fixed inset-0 -z-10 blur-3xl`). 

#### Two-Phase State Transition Model
The application avoids multi-page routing, executing a clean 2-phase DOM state transition governed by the signaling state:

```
+-----------------------------------------------------------------------------+
|                                HEADER & NAV                                 |
| VGO-QUICKCLIP PRO [PRO]  ⚡ Truyền file & văn bản hai chiều   [❓ Cách dùng] |
| Connection Pill: [ 🟡 Chờ kết nối... ] -> [ 🟢 ĐÃ KẾT NỐI HAI CHIỀU ]       |
+-----------------------------------------------------------------------------+
|                                                                             |
|  PHASE 1: UNCONNECTED STATE (`#connect-full`)                               |
|  +-----------------------------------+-----------------------------------+  |
|  | Cột Trái (Cách 1: Máy kia quét mã)| Cột Phải (Cách 2: Quét/Nhập mã)   |  |
|  | - Mã QR lớn (260px) + glow-ring   | - [ 📷 Bật camera quét QR ]       |  |
|  |   "👆 Bấm vào mã để phóng to"     | - [ Gõ mã: [ GARH8F ] [ Nối ] ]   |  |
|  | - Phòng: [ G A R H 8 F ]          | - [ 🔄 Tạo lại mã kết nối mới ]   |  |
|  +-----------------------------------+-----------------------------------+  |
|                                                                             |
|  ========================= TRANSITION ON PEER_JOINED =====================  |
|                                                                             |
|  PHASE 2: CONNECTED STATE (`#connect-mini` + `#panel-transfer`)             |
|  +-----------------------------------------------------------------------+  |
|  | `#connect-mini`: 🟢 ĐÃ KẾT NỐI HAI CHIỀU - Phòng GARH8F (LAN/Internet)|  |
|  |                  [ 🔌 Nối lại kênh ]     [ 🔄 Ngắt & tạo mã mới ]     |  |
|  +-----------------------------------------------------------------------+  |
|  | `#panel-transfer`:                                                    |  |
|  | ┌───────────────────────────────┐ ┌───────────────────────────────────┐ |  |
|  | │ 1. Bắn chữ / văn bản / OTP    │ │ 2. Bắn file bất kỳ (Tối đa 10k)   │ |  |
|  | │ [ Textarea.............. ]   │ │ [ Chọn file... ] [ 📤 Gửi file ]  │ |  |
|  | │ [ ⚡ Bắn văn bản ]            │ │                                   │ |  |
|  | └───────────────────────────────┘ └───────────────────────────────────┘ |  |
|  | ┌───────────────────────────────────────────────────────────────────┐ |  |
|  | │ 3. Trung tâm truyền file: Tiến độ song song (📥 NHẬN / 📤 GỬI)     │ |  |
|  | └───────────────────────────────────────────────────────────────────┘ |  |
|  | ┌───────────────────────────────────────────────────────────────────┐ |  |
|  | │ 4. Nội dung nhận được: [ Text hiển thị ] [ 📋 Copy ]                │ |  |
|  | └───────────────────────────────────────────────────────────────────┘ |  |
+-----------------------------------------------------------------------------+
```

1. **Unconnected State (`#connect-full`)**:
   - Desktop: Balanced 2-column grid layout; Mobile: Collapses vertically into a single column.
   - Left Column: Prominently renders the 260px QR code wrapped in an animated glow ring (`glow-ring`), captioned *"👆 Bấm vào mã để phóng to"*, accompanied by the monospaced 6-character room code (`#room-display`).
   - Right Column: Highlights an action button *"📷 Bật camera quét QR"*, followed by a divider *"hoặc nhập mã"*, an alphanumeric input field (`#code-input`) with a *"Nối"* trigger button, and a reset button *"🔄 Tạo lại mã kết nối mới"*.
2. **Connected State (`#connect-mini` + `#panel-transfer`)**:
   - The large pairing box `#connect-full` is removed from view.
   - It is replaced by a slim, compact banner `#connect-mini` (`border-emerald-500/30 bg-emerald-500/10`) featuring a green indicator `🟢`, connection status *"ĐÃ KẾT NỐI HAI CHIỀU - Phòng GARH8F [Wi-Fi/LAN hoặc Internet]"*, a reconnect channel button `🔌 Nối lại kênh`, and a disconnect button `🔄 Ngắt & tạo mã mới`.
   - The transfer workplace `#panel-transfer` is revealed, comprising Text Sharing, File Sharing, Real-Time Progress Dashboard, and Received Text Viewer.

### 2.2 Room Lifecycle & Symmetrical Pairing Flow
VGO implements a frictionless **Symmetrical 2-Peer Connection Model**. Unlike asymmetrical systems that mandate host invitation followed by explicit guest approval prompts, VGO treats both peers identically upon joining the room code:

1. **Room Code Generation**:
   - Generated using a 32-character ambiguity-free Crockford Base32 alphabet:
     ```javascript
     const charset = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Omits 0, O, 1, I
     function makeRoomId() {
       const buf = new Uint8Array(6);
       crypto.getRandomValues(buf);
       return Array.from(buf, b => charset[b % charset.length]).join('');
     }
     ```
   - Room code regex validation: `/^[A-Z0-9]{4,16}$/`.
2. **URL Parameter Parsing & Deep Linking**:
   - The application inspects `window.location.search` for `?r=` or `?room=`.
   - A dedicated short endpoint `GET /c?r=GARH8F` renders the application directly, minimizing QR payload density to ensure instantaneous optical scanning by mobile cameras.
   - Input sanitizer `parseRoomCode(input)` automatically extracts the 6-character code if the user pastes a complete URL.
3. **Session Caching**:
   - Persisted to browser storage: `localStorage["qc-room"] = { id: roomId, t: Date.now() }`.
   - Room codes retain a 6-hour client validity period (`6 * 3600 * 1000 ms`). Reloading the page without URL query parameters automatically restores the prior room session.
4. **QR Code Zoom & In-Web Camera Scanner**:
   - **Click-to-Zoom**: Clicking the rendered QR code triggers a SweetAlert2 modal displaying an enlarged QR code with high-contrast margins, facilitating scanning from across conference desks or across computer monitors.
   - **Dual-Engine In-App Camera Scanner**: Clicking *"📷 Bật camera quét QR"* initializes an in-browser SweetAlert2 video viewport using `navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } })`.
   - Scanner pipeline implements a prioritized 2-layer detection loop running every 150ms (`scanTimer = setTimeout(..., 150)`):
     - **Layer 1 (Native Hardware Acceleration)**: Probes `window.BarcodeDetector` with `formats: ['qr_code']`.
     - **Layer 2 (Software Fallback)**: Renders the video frame to an off-screen canvas downscaled to a maximum dimension of 640px (`Math.min(640, videoWidth)`), configured with `getContext('2d', { willReadFrequently: true })` to prevent CPU-GPU sync stalls, and decodes via `jsQR`.
     - Once recognized, the modal closes immediately (`Swal.close()`) and triggers `switchRoom(detectedRoom)`.
5. **Self-Pairing & Collision Guards**:
   - Entering the device's own local room code triggers a non-blocking toast: *"Đây là mã của chính máy này, hãy nhập mã của máy kia"*.
   - If a third device attempts to enter an occupied room, the SignalR Hub emits `Error: "Kết nối này đã đầy!"`, prompting the client to retry up to 4 times before generating a fresh room code.

### 2.3 Content Sharing Workflows

#### A. Text, Snippet & OTP Sharing Workflow
Designed for rapid cross-device clipboard transmission (e.g., banking OTPs, 2FA codes, long URLs, credentials, code snippets):
- **User Interface**: Dedicated text area with placeholder *"Nhập hoặc dán văn bản cần gửi..."* and dispatch button *"⚡ Bắn văn bản"*.
- **Payload Capacity & Slicing**:
  - Maximum text capacity: **6,000,000 characters** (~6 million UTF-16 code units).
  - Slice size: `TEXT_PART = 12,000` characters per message packet.
  - Maximum packet slices: `TEXT_MAX_PARTS = 500`.
  - UTF-16 Surrogate Safety: The slicing algorithm verifies high/low surrogate pairs (`0xD800`–`0xDBFF`), backing off by 1 code point if a boundary splits an emoji or multi-byte glyph.
- **DataChannel Wire Format**:
  ```json
  {
    "type": "text",
    "id": "m1k2a3b4_xyz",
    "part": 0,
    "parts": 1,
    "data": "Văn bản mẫu / OTP: 482910"
  }
  ```
- **Receiver UX & Clipboard Ingestion**:
  - Received text is assembled in memory and rendered inside a monospaced panel (`#text-box`) styled in `text-emerald-400`.
  - Dispatches immediate 120ms haptic feedback (`navigator.vibrate(120)`).
  - Displays toast notification: *"Đã nhận văn bản. Bấm 'Copy' để sao chép."*
  - Dedicated *"📋 Copy"* button executes dual-mode clipboard write: invokes asynchronous `navigator.clipboard.writeText(text)`; if permission is denied, falls back to injecting a temporary off-screen `<textarea>` and calling `document.execCommand('copy')`.

#### B. Multi-File Batch Transfer Workflow
Engineered to handle high-volume file transfers up to 10,000 files per single dispatch:
1. **Pre-flight Offer & Zero-Byte Cloud File Detection**:
   - Sender selects files via `<input type="file" multiple>`.
   - The pre-flight validator intercepts files where `file.size === 0`. On mobile platforms (notably iOS Safari and iCloud Photos), zero-byte files signify cloud thumbnails whose binaries have not been downloaded to local flash storage.
   - VGO isolates these files and presents a descriptive modal:
     > *"X file có dung lượng 0 byte. Bị bỏ qua vì rỗng hoặc chưa tải về máy... Hãy tải file về máy rồi chọn lại."*
2. **Offer / Consent Handshake**:
   - The sender computes a batch descriptor: `batchId`, total file count, aggregate byte size, and an abbreviated manifest slice (up to 300 files within a 36 KB JSON budget `OFFER_LIST_BUDGET = 36,000`).
   - Sender transmits `{ type: "offer", batchId, count, total, files }` over the DataChannel.
   - The receiver vibrates (`[200, 100, 200] ms`), flashes the document title (`"📥 Có file đến! - VGO QuickClip"`), and renders an **Offer Card** in the Transfer Center with buttons: **"Nhận"** or **"Từ chối"**.

#### C. Dual-Engine Storage Architecture on Receiver
To solve browser memory limitations, VGO deploys a bifurcated storage strategy based on client environment capabilities:

```
                            [ Incoming File Batch Offer ]
                                          │
                        Is window.showDirectoryPicker supported?
                                    (Desktop Chromium)
                                    ┌─────┴─────┐
                               YES │           │ NO (Mobile / Safari / Firefox)
                                   ▼           ▼
               ┌────────────────────────┐  ┌───────────────────────────────────┐
               │ showDirectoryPicker()  │  │ Check Aggregate Size > 500 MB     │
               │ Direct Disk Streaming  │  │ (RAM Exhaustion Guard)            │
               └───────────┬────────────┘  └─────────────┬─────────────────────┘
                           │                             │
                           ▼                             ├─────────────────────┐
              ┌────────────────────────┐                 ▼                     ▼
              │ Open FileSystem-       │          Size > 500 MB          Size <= 500 MB
              │ WritableFileStream     │                 │                     │
              │ Flush chunks every 8MB │          Show Warning Dialog:   Buffer chunks
              │ Direct to storage disk │          "Risk of tab crash"    into RAM Blobs
              └────────────────────────┘          User can proceed       Trigger <a download>
                                                         │                     │
                                                         └──────────►──────────┘
```

1. **Engine 1: Native Streaming Disk Storage (Desktop Chrome, Edge, Opera)**:
   - Upon clicking "Nhận", receiver triggers `window.showDirectoryPicker({ mode: 'readwrite' })`.
   - The user selects the target directory **once** for the entire batch.
   - Incoming binary chunks are written sequentially via `FileSystemWritableFileStream`.
   - Buffer flushing occurs in 8 MiB intervals (`FLUSH_SIZE = 8,388,608 bytes`).
   - Advantage: Zero browser RAM footprint; capable of streaming 50+ GB without memory leaks.
2. **Engine 2: RAM Blob Fallback with 500MB Exhaustion Guard (Mobile Browsers, Safari, Firefox)**:
   - For environments lacking the File System Access API, incoming chunks must be collected in volatile memory.
   - Before accepting, the application checks `totalSize > RAM_WARN` (`524,288,000 bytes` / 500 MB).
   - If exceeded, it triggers an advisory alert:
     > *"Lô này X MB. Trình duyệt này không ghi thẳng xuống đĩa được nên toàn bộ file sẽ nằm trong RAM rồi mới tải về, tab có thể treo hoặc tự tải lại. Nên nhận bằng Chrome/Edge trên máy tính."*
   - If confirmed, chunks are aggregated into `Blob` instances, and individual file downloads are initiated sequentially via synthetic `<a download="..." href="blob:...">` click dispatches.

### 2.4 Post-Transfer Feedback, Security Sandboxing & Directory Tools
1. **Celebratory Feedback**:
   - Upon completing a batch transfer, the UI fires celebratory confetti via `canvas-confetti` (`confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } })`), dispatches a 300ms haptic vibration (`navigator.vibrate(300)`), and sounds a chime.
2. **Directory Reveal & Clipboard Extraction**:
   - `📂 Xem thư mục`: Because web applications cannot directly invoke native OS file explorers (e.g. Windows Explorer, macOS Finder), VGO leverages a web-standard trick: invoking `window.showOpenFilePicker({ startIn: dirHandle })`. This forces the operating system's native file dialog to open directly focused inside the download folder.
   - `📋 Copy tên thư mục`: Copies the folder path string to the system clipboard.
3. **Safe File Preview Whitelist**:
   - To mitigate risks associated with untrusted executable files, the *"Xem file"* trigger applies strict MIME sandboxing before opening a Blob or local handle in a browser tab:
     ```javascript
     const SAFE_MIME_REGEX = /^(image\/(png|jpeg|gif|webp|bmp|avif)|video\/(mp4|webm)|audio\/(mpeg|mp4|wav|ogg|webm)|text\/plain|application\/pdf)/i;
     ```
   - Binary executables (`.exe`, `.bat`, `.sh`, `.vbs`, `.msi`) are rejected from in-browser preview, preventing accidental drive-by executions.
4. **Granular Retry Engine**:
   - The Transfer Center maintains per-file error states (`failed`). Users can retry specific individual failed files (`retryOne(idx)`) or trigger a global re-dispatch (`retryAll()`) without re-transmitting successful files.

---

## 3. Underlying Technical Mechanism & Communication Breakdown

### 3.1 Network Topology & Signaling Infrastructure
VGO QuickClip Pro runs its signaling plane on an ASP.NET Core SignalR 8.0 Hub exposed at `https://edu.vgo.io.vn/p2p-hub`.

```
[ Client A ]                     [ SignalR Hub ]                    [ Client B ]
     │                         (edu.vgo.io.vn)                            │
     │── POST /negotiate ────────────►│                                   │
     │◄─ ConnectionToken, Transports ─│                                   │
     │── WebSocket Connect ──────────►│                                   │
     │                                │◄── POST /negotiate ───────────────│
     │                                │◄── WebSocket Connect ─────────────│
     │                                │                                   │
     │── JoinRoom(roomId, clientKey) ─►│                                   │
     │                                │◄── JoinRoom(roomId, clientKey) ───│
     │                                │── PeerJoined() ──────────────────►│
     │                                │                                   │
     │── GetTurnCredentials() ───────►│                                   │
     │◄─ Coturn Ephemeral Auth ───────│                                   │
     │                                │◄── GetTurnCredentials() ──────────│
     │                                │── Coturn Ephemeral Auth ─────────►│
     │                                │                                   │
     │── SendSignal(SDP Offer) ──────►│── ReceiveSignal(SDP Offer) ──────►│
     │◄── ReceiveSignal(SDP Answer) ──│◄── SendSignal(SDP Answer) ────────│
     │── SendSignal(ICE Candidate) ──►│── ReceiveSignal(ICE Candidate) ──►│
     │                                │                                   │
     │================== DIRECT WebRTC PEER CONNECTION ==================│
     │◄══════════════════ [RTCDataChannel: fileStream] ══════════════════►│
```

#### SignalR Hub Invocations & Event Contracts
1. **Methods Invoked by Client (`connection.invoke`)**:
   - `JoinRoom(string roomId, string clientKey, bool isInitiator)`: Joins the designated room code. Passes a 24-character Base62 `clientKey` generated per tab session.
   - `LeaveRoom(string roomId)`: Explicitly unregisters the peer from the room.
   - `SendSignal(string roomId, string signalJson)`: Relays serialized SDP offers, answers, and ICE candidate structures directly to the counterpart peer.
   - `GetTurnCredentials()`: Dynamically fetches ephemeral Coturn credentials.
2. **Events Listened to by Client (`connection.on`)**:
   - `PeerJoined()`: Notifies the incumbent peer that a counterpart has arrived, triggering the creation of the WebRTC `RTCPeerConnection` and SDP Offer.
   - `ReceiveSignal(string signalJson)`: Delivers the remote peer's SDP or ICE candidate payload.
   - `PeerDisconnected()`: Informs the remaining peer that the counterpart terminated their session or closed their browser tab.
   - `Replaced()`: Emitted when a new tab opens the same room using the identical `CLIENT_KEY`, enforcing single-tab active ownership.
   - `Error(string message)`: Signals business logic rejections (e.g., room capacity saturation, rate limiting).

### 3.2 Dynamic Coturn TURN Relay & Route Telemetry
To guarantee connectivity across enterprise symmetric NATs, cellular carrier CGNATs, and restrictive corporate firewalls, VGO integrates a dedicated Coturn relay instance at `103.97.132.196:3478`.

1. **Time-Limited TURN Authentication**:
   - Invocations to `GetTurnCredentials()` return short-lived HMAC credentials with an 1800-second (30-minute) TTL:
     ```json
     {
       "username": "1795079531:_xJPlJOMXxABdPb7UnzEmw",
       "credential": "IvXIrrJ6lXZ1JlXKTFYwvLYJRhs=",
       "ttlSeconds": 1800,
       "urls": [
         "stun:stun.cloudflare.com:3478",
         "turn:103.97.132.196:3478?transport=udp"
       ]
     }
     ```
2. **Route Detection Telemetry**:
   - During the WebRTC session, `detectRoute(peerConnection)` executes periodic evaluations of `peerConnection.getStats()`, inspecting the `candidate-pair` object whose state is `succeeded`:
     - If both local and remote candidate types are `host`: Marked as **`LAN_DIRECT`** (*"trực tiếp cùng Wi-Fi/LAN"*).
     - If candidate types are `srflx` or `prflx`: Marked as **`NAT_P2P`** (*"trực tiếp qua Internet"*).
     - If candidate types contain `relay`: Marked as **`TURN_RELAY`** (*"qua máy chủ trung chuyển (TURN)"*).
3. **Bandwidth Ceiling Policy on Relay Routes (`RELAY_LIMIT = 300MB`)**:
   - To prevent relay server bandwidth exhaustion, active transfers over a `TURN_RELAY` route are restricted to 300 MB per batch.
   - If `batchTotalBytes > 314,572,800`, the transfer offer is blocked and the UI displays alert `#turn-warn`:
     > *"⚠️ Đang đi qua máy chủ trung chuyển (TURN): hai thiết bị không thông mạng trực tiếp... mỗi lượt giới hạn tối đa 300 MB. Hãy đưa 2 máy vào cùng một Wi-Fi rồi bấm 'Nối lại kênh' để bắn file lớn với tốc độ tối đa."*

### 3.3 WebRTC DataChannel Streaming & Flow Control
Data transmission relies on a single WebRTC DataChannel labeled `fileStream`, configured with `{ ordered: true }` and `binaryType = "arraybuffer"`.

#### Data Multiplexing Protocol
The channel multiplexes metadata control structures and raw file chunk streams by discriminating data types on `channel.onmessage`:
```javascript
channel.onmessage = (event) => {
  if (typeof event.data === "string") {
    handleControl(JSON.parse(event.data));
  } else if (event.data instanceof ArrayBuffer) {
    handleChunk(event.data);
  }
};
```

#### Dual-Stage Backpressure Architecture
WebRTC file transfer engines frequently suffer from two failure modes:
1. Sender queues memory faster than the network can transmit, bloating `dataChannel.bufferedAmount` until the browser tab crashes (OOM).
2. Network transmits faster than the receiver can flush bytes to the physical drive, causing unwritten chunks to accumulate in receiver memory until the tab crashes.

VGO solves both issues through a synchronized dual-stage backpressure pipeline:

```
[ Sender Disk ] ────► Read Block (4MB) ────► Slice Chunks (64KB)
                                                     │
                                                     ▼
                                      ┌─────────────────────────────┐
                                      │ Network Backpressure Check  │
                                      │ bufferedAmount > 1.5 MB?    │
                                      └──────────────┬──────────────┘
                                          YES │             │ NO
                                              ▼             ▼
                                         Pause Sender   Send via DataChannel
                                         Wait for Low   (64KB ArrayBuffer)
                                         Watermark          │
                                         (512 KB)           ▼
                                                     [ WebRTC SCTP ]
                                                            │
                                                            ▼
                                      ┌─────────────────────────────┐
                                      │ Receiver Chunks Accumulate  │
                                      │ Flush to Disk every 8 MB    │
                                      └──────────────┬──────────────┘
                                                            │
                                                            ▼
                                              Send { type: "written" } Ack
                                                            │
                                                            ▼
                                      ┌─────────────────────────────┐
                                      │   Disk Backpressure Check   │
                                      │ (Sent - Written) > 128 MB?  │
                                      └──────────────┬──────────────┘
                                          YES │             │ NO
                                              ▼             ▼
                                         Pause Sender   Continue Pumping
                                         until receiver Chunks
                                         acknowledges
```

- **Pipelined Chunking Constants**:
  - `MAX_CHUNK = 65,536` (64 KiB): Negotiated maximum chunk size sent across the SCTP transport.
  - `BLOCK_SIZE = 4,194,304` (4 MiB): Sender pipelined slice block read from disk into RAM.
  - `FLUSH_SIZE = 8,388,608` (8 MiB): Receiver disk write buffer before calling `writableStream.write()` or disk sync.
- **Stage 1: Network Watermark Throttling**:
  - `HIGH_WATER = 1,572,864` (1.5 MiB): When `dataChannel.bufferedAmount > HIGH_WATER`, the sender loop pauses.
  - `LOW_WATER = 524,288` (512 KiB): Sets `dataChannel.bufferedAmountLowThreshold = LOW_WATER`. Pumping resumes when the browser emits `onbufferedamountlow`.
- **Stage 2: End-to-End Disk Backpressure Throttling**:
  - `MAX_UNWRITTEN = 134,217,728` (128 MiB): As the receiver commits chunks to disk, it sends back control messages `{ type: "written", batchId, idx, bytes }`.
  - The sender tracks `bytesSent - receiverWrittenBytes`. If this difference exceeds 128 MiB, the sender pauses reading from local disk, regardless of network buffer capacity, allowing slow mechanical drives or busy mobile flash storage to catch up.

### 3.4 Session Lifecycle, Split-Brain Protection & Persistence
1. **Split-Brain Tab Replacement Guard**:
   - Each browser session creates a 24-character Base62 token stored in `sessionStorage["qc-ck"]` (`CLIENT_KEY`).
   - When connecting, `JoinRoom(roomId, clientKey)` registers the key.
   - If the user duplicates or reopens the same room in another tab within the same browser instance, the SignalR Hub emits `Replaced()` to the original tab.
   - The original tab immediately tears down its WebRTC peer connection and renders an overlay: *"Phòng đang mở ở tab khác"*, preventing split-brain state corruption.
2. **Crash-Safe Transfer Resumption (IndexedDB)**:
   - Metadata for active batches is saved into IndexedDB database `vgo-quickclip`, object store `kv`, with keys `inbox` and `outbox` under a 24-hour expiration window (`Date.now() - saved < 86,400,000`).
   - If the tab crashes or reloads mid-batch, reopening the room reveals a recovery banner:
     *"Lô NHẬN dở dang từ lần trước. Đã lưu X/Y file... Bấm tiếp tục để nhận nốt"*.
   - **Receiver Resume Flow**: Clicking *"Tiếp tục nhận"* re-requests permissions for the stored directory handle (`dirHandle.requestPermission({ mode: 'readwrite' })`), inspects files already on disk, marks completed files, and transmits `{ type: "resume", batchId, doneIdx }`.
   - **Sender Resume Flow**: Sender re-selects the source files. The application matches files by `name` and `size`, bypasses verified files, and resumes streaming missing chunks.

### 3.5 Mobile Hardware & Browser Optimizations
1. **Screen Wake Lock API (`navigator.wakeLock`)**:
   - Mobile operating systems (iOS and Android) aggressively throttle background CPU cycles and suspend WebSockets/WebRTC DataChannels within 30 seconds of the screen dimming.
   - Upon commencing file transmission, VGO acquires a screen wake lock:
     ```javascript
     let wakeLock = null;
     async function lockScreen() {
       try {
         if ('wakeLock' in navigator) {
           wakeLock = await navigator.wakeLock.request('screen');
         }
       } catch (err) { /* ignore */ }
     }
     ```
   - Accompanied by a pulsing UI alert `#mobile-sleep-warn`:
     > *"⚠️ LƯU Ý: Vui lòng KHÔNG tắt màn hình hoặc chuyển app khác trong lúc đang truyền file!"*
2. **In-App Browser Sandbox Detection**:
   - Embedded webviews inside social messaging platforms (Zalo, Facebook Messenger, Instagram, Line) restrict camera hardware access and prohibit filesystem writes.
   - VGO inspects the User-Agent on load:
     ```javascript
     const IN_APP_REGEX = /Zalo|FBAN|FBAV|FB_IAB|\bLine\/|Instagram|; wv\)/i;
     if (IN_APP_REGEX.test(navigator.userAgent)) {
       document.getElementById('inapp-warn').classList.remove('hidden');
     }
     ```
   - Displays a prominent amber warning banner instructing users to open the page in native Chrome or Safari.
3. **GPU & CPU Throttling Shield (`.transferring`)**:
   - Processing WebRTC chunks while concurrently rendering heavy CSS effects can cause CPU thermal throttling and frame drops on budget mobile devices.
   - During active transfer sessions, VGO adds class `.transferring` to `<body>`:
     ```css
     body.transferring * {
       animation: none !important;
       transition: none !important;
       backdrop-filter: none !important;
     }
     body.transferring .blur-3xl {
       display: none !important;
     }
     ```
   - This relieves the GPU, dedicating maximum system throughput to network packet processing and disk I/O.

### 3.6 Satellite Tool Integration (Image-to-PDF Bridge)
VGO integrates with a companion utility `https://vgo.io.vn/imgtopdf` via an IndexedDB shared storage bridge (`VGO_BRIDGE_DB`, object store `bridge`, key `pending_pdf`):
- When an image-to-PDF conversion completes on `/imgtopdf`, the resulting PDF binary is written to the shared IndexedDB store.
- Upon visiting or returning to `/clip`, `checkAndMountBridgeFile()` extracts the stored Blob, constructs a synthetic `File` object, populates the file selection queue, and displays a ready card: *"📄 Tệp PDF đã sẵn sàng gửi (X MB) [✕ Bỏ tệp]"*.

---

## 4. PeerDrop Codebase Architecture & Current Capability Deep Dive

### 4.1 Technology Stack & Deployment Model
PeerDrop is structured as an enterprise-grade, high-concurrency P2P file transfer platform:
- **Backend**: `src/server` running ASP.NET Core 10 (.NET 10.0) minimal API and SignalR Hub (`/hubs/peer`), managed via `SessionRegistry.cs` and `ActorAuthentication.cs`.
- **Frontend**: `src/web` built with React 19.3.1, TypeScript 7.0.2, and Vite 8.3.8.
- **Client Dependencies**:
  - `@microsoft/signalr` (v10.0.11) for real-time signaling.
  - `@noble/hashes` (v2.4.0) for streaming cryptographic SHA-256 operations.
  - `idb` (v8.0.4) for IndexedDB transaction management.
  - `qrcode` (v1.5.4) and `jsqr` (v1.4.0) for pairing QR code generation and webcam scanning.
- **Security & Authorization Architecture**:
  - Employs 256-bit cryptographic anonymous actor tokens issued in `__Host-peerdrop` (or `peerdrop-http` on non-HTTPS origins) cookies with `HttpOnly`, `SameSite=Strict`, and `Secure` attributes.
  - Validates `Origin` and `Host` headers against configured public origins and verifies `X-CSRF-TOKEN` headers.
  - WebRTC connection configuration (`GET /api/connection-config`) supplies STUN server lists (`PeerDrop:StunUrls`), explicitly restricting traffic to direct P2P connections.

### 4.2 WebRTC Framing, Integrity & Storage Subsystems
PeerDrop implements an integrity-first data pipeline designed to prevent data corruption during massive file transfers:

```
+-----------------------------------------------------------------------------+
|                      PEERDROP 64-BYTE BINARY FRAME                          |
+-----------------------------------------------------------------------------+
| Bytes 00-07: Protocol Magic Bytes ([80, 68, 82, 80, 1, 1, 0, 0] = PDRP v1.1)|
| Bytes 08-23: Transfer ID (UUID - 16 bytes)                                  |
| Bytes 24-39: Session Epoch (UUID - 16 bytes)                                |
| Bytes 40-43: Block Index (uint32 - 4 bytes)                                 |
| Bytes 44-51: Chunk Offset (uint64 - 8 bytes)                               |
| Bytes 52-55: Payload Length (uint32 - 4 bytes)                              |
| Bytes 56-63: Reserved Zero Padding (8 bytes)                                |
| Bytes 64-..: Binary Payload Chunk (up to 16,320 bytes)                      |
+-----------------------------------------------------------------------------+
```

1. **Protocol Framing (`framing.ts`, `protocol-validation.ts`)**:
   - Channel label: `peerdrop-data`, ordered and reliable.
   - Binary data frames carry a structured 64-byte binary header, enabling stateless chunk routing and out-of-order verification.
   - Integrity blocks are fixed at 1 MiB (`BLOCK_BYTES = 1,048,576`). Each block is announced by a `BLOCK_BEGIN` frame containing the block's SHA-256 digest, followed by chunk payloads and confirmed by `BLOCK_END`.
2. **Streaming Cryptographic Hashing**:
   - Operates a dedicated Web Worker (`hash-worker.ts`) using `@noble/hashes`.
   - Computes whole-file SHA-256 digests on the fly and verifies block hashes incrementally without loading entire gigabyte files into browser memory.
3. **OPFS Direct Streaming & IndexedDB Journaling**:
   - Receiver writes directly to the Origin Private File System using an asynchronous Web Worker (`opfs-worker.ts`) managing `FileSystemSyncAccessHandle` writes and flushes.
   - Transfer state, block hashes, and durable byte offsets are recorded to IndexedDB journals.
   - Concurrency is managed via the Web Locks API (`navigator.locks`).
   - Crash recovery (`recovery.ts`): Upon reload, uncommitted trailing bytes are truncated, verified blocks are re-checked, and a `RESUME_OFFER` is sent to the sender to resume seamlessly.
4. **File Exportation Engine (`export.ts`, `directory-destination.ts`)**:
   - Verified files in OPFS are exported to the user's filesystem via:
     - `showDirectoryPicker()`: Used for batch transfers to write directly into an external folder.
     - `showSaveFilePicker()`: Used for single-file exports.
     - Synthetic `<a>` tag Blob download fallback.

### 4.3 Room Lifecycle & Asymmetric Approval Workflow
- **Pairing Codes**: Generated using Crockford Base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`) producing 5-character codes (e.g. `K7M4P`).
- **Topology**: Strictly **1-to-1** (`OwnerId` and optional `GuestId`).
- **Owner Approval Gate**:
  - When a guest submits a room code via `POST /api/join-requests`, the server creates a `JoinRequestView` with a 3-byte random hex verification reference (e.g., `A7B2C1`).
  - The owner receives a `JoinRequested` event on SignalR.
  - The owner must manually verify the reference code and click "Chấp thuận" (`POST /api/sessions/{id}/requests/{requestId}/approve`).
  - Unapproved requests expire after 60 seconds (`PendingTtl`).

### 4.4 Existing Constraints & Technical Gaps
1. **STUN-Only Policy (No TURN Relay)**:
   - `Program.cs` explicitly validates ICE server configuration and rejects `turn:` or `turns:` schemes.
   - Consequently, PeerDrop connections fail when both peers operate behind symmetric NATs or restrictive cellular firewalls.
2. **Absence of Text / Clipboard Sharing**:
   - The entire codebase is modeled exclusively around `FileManifest`, `DataFrame`, and batch filesystem descriptors. There is no mechanism to share text snippets, clipboard contents, or OTPs.
3. **Batch Size Limitation**:
   - Batch transfers are hard-capped at 32 files (`BATCH_MAX_FILES = 32`). Files transfer sequentially, where each file must be verified and saved to disk before the next begins.
4. **Mobile Platform Friction**:
   - Relies heavily on `showDirectoryPicker()` for multi-file transfers, which fails on iOS Safari and mobile Chrome.
   - Lacks Screen Wake Lock integration, leading to aborted transfers when mobile screens lock.
   - Lacks in-app browser detection and GPU animation throttling.

---

## 5. Side-by-Side Capability Matrix

| # | Dimension / Feature | Competitor: VGO QuickClip Pro | Existing Implementation: PeerDrop | Parity Status & Impact Assessment |
|---|---------------------|-------------------------------|-----------------------------------|-----------------------------------|
| **1** | **Signaling Transport** | ASP.NET Core SignalR 8.0 Hub (`/p2p-hub`) with WebSockets, SSE, and LongPolling fallbacks | ASP.NET Core 10 SignalR Hub (`/hubs/peer`) with WebSockets transport | **Equivalent**: Both utilize high-performance ASP.NET SignalR signaling hubs. |
| **2** | **NAT Traversal & Relays** | Google/Cloudflare STUN + Dynamic Coturn TURN relay (`GetTurnCredentials`) with 30-min TTL | STUN only (`PeerDrop:StunUrls`); TURN explicitly prohibited in server configuration | **PeerDrop Deficit (High)**: PeerDrop fails on symmetric NATs and cellular networks. |
| **3** | **Relay Bandwidth Policy** | Real-time candidate inspection (`detectRoute`); 300MB batch cap on TURN routes | Not applicable (no TURN support) | **PeerDrop Deficit**: PeerDrop needs TURN support plus quota protection. |
| **4** | **Room Pairing Topology** | Symmetrical 1-to-1 room code; both peers enter identical code; no owner approval prompt | Asymmetric Owner vs Guest; Owner must manually approve guest request | **UX Deficit (High)**: PeerDrop introduces high friction for personal cross-device transfers. |
| **5** | **Room Code Format** | 6-character Crockford Base32 (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`) | 5-character Crockford Base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`) | **Equivalent**: Both use ambiguity-free Crockford alphabets. |
| **6** | **Deep Linking & URLs** | Supported via `?r=GARH8F`, `?room=`, and short endpoint `/c?r=GARH8F` | Supported via URL query parameters and deep linking | **Equivalent**: Both support parameter-based room loading. |
| **7** | **QR Code Interaction** | QR code rendered with click-to-zoom modal (`Swal.fire`) | QR code rendered in PairingPanel with modal zoom view | **Equivalent**: Both provide QR display and zoom. |
| **8** | **Camera QR Scanner** | In-app webcam scanner using `BarcodeDetector` API + `jsQR` (640px canvas, `willReadFrequently`) | In-app camera scanner using `jsqr` library | **Equivalent**: Both support native in-browser QR scanning. |
| **9** | **Text / Clipboard Sharing** | "Bắn chữ / văn bản / OTP" up to 6,000,000 characters; 12KB chunks; 1-click copy; 120ms haptic | **Completely absent** (0% text sharing support) | **PeerDrop Deficit (Critical)**: Major missing core functional feature. |
| **10** | **File Batch Capacity** | Up to 10,000 files per batch | Capped at 32 files per batch (`BATCH_MAX_FILES = 32`) | **PeerDrop Deficit (Medium)**: PeerDrop cannot handle large photo library transfers. |
| **11** | **Zero-Byte Cloud File Detection**| Filters 0-byte un-downloaded iCloud/Google Photos files with descriptive warning | No explicit pre-flight filtering for 0-byte cloud stub files | **PeerDrop Deficit (Medium)**: Causes confusion during iOS photo transfers. |
| **12** | **Storage Engine (Desktop)** | Native File System Access API (`showDirectoryPicker`) direct streaming | Native OPFS SyncAccessHandle worker + `showDirectoryPicker` export | **PeerDrop Superior**: OPFS provides isolated, crash-resilient block storage. |
| **13** | **Storage Engine (Mobile)** | In-memory Blob buffering with 500MB RAM exhaustion warning dialog | OPFS worker storage with fallback to individual synthetic Blob downloads | **PeerDrop Superior / UX Deficit**: OPFS works well, but mobile batch export lacks clear RAM warnings. |
| **14** | **Data Framing & Headers** | Dynamic multiplexing (string JSON control vs raw binary ArrayBuffer chunks) | 64-byte binary header (magic, UUID transferId, epoch, blockIndex, uint64 offset, payload length, padding) | **PeerDrop Superior**: PeerDrop's structured header enables out-of-order block routing. |
| **15** | **Cryptographic Verification**| None (relies exclusively on SCTP transport checksums) | Block-level incremental SHA-256 (1MB blocks) + full-file SHA-256 via Web Worker | **PeerDrop Superior**: PeerDrop guarantees end-to-end cryptographic integrity. |
| **16** | **Network Backpressure** | `HIGH_WATER = 1.5MB`, `LOW_WATER = 512KB` via `onbufferedamountlow` | `highWater = 1MB`, `lowWater = 256KB` via `bufferedAmount` polling/events | **Equivalent**: Both prevent DataChannel transport queue bloat. |
| **17** | **Disk Write Backpressure** | Receiver sends `{ type: "written" }`; sender pauses if delta > 128MB | 4MB credit-based windowing (`FILE_ACCEPT`, `CHECKPOINT_ACK`) | **Equivalent**: Both prevent fast senders from overflowing slow receiver storage. |
| **18** | **Session Durability / Resume** | IndexedDB stores batch manifest for 24 hours; resumes via name/size matching | IndexedDB stores block journals; resumes at verified block byte offset | **PeerDrop Superior**: PeerDrop resumes mid-file at block boundaries; VGO resumes file boundaries. |
| **19** | **Split-Brain Tab Protection** | Enforces single-tab ownership via 24-char Base62 `CLIENT_KEY` and `Replaced()` event | Server-side actor credentials; no explicit same-browser tab preemption | **PeerDrop Deficit (Low)**: Opening multiple tabs can lead to connection confusion. |
| **20** | **Screen Wake Lock** | Screen Wake Lock API (`navigator.wakeLock`) prevents mobile sleep during transfers | Absent; mobile browsers sleep and drop DataChannels | **PeerDrop Deficit (High)**: Causes high failure rate on mobile devices. |
| **21** | **In-App Browser Handling** | Detects Zalo, Facebook, Instagram webviews and alerts user to open Chrome/Safari | Absent; fails silently or crashes inside embedded webviews | **PeerDrop Deficit (Medium)**: High friction for Vietnamese social app users. |
| **22** | **GPU / Animation Throttling**| `.transferring` class disables CSS animations, transitions, and backdrop blurs | Animations and effects remain active during heavy data transfers | **PeerDrop Deficit (Low)**: May cause UI lag on low-end mobile devices. |
| **23** | **Post-Transfer Experience** | Confetti animation (2500ms), 300ms vibration, safe MIME preview whitelist, folder reveal | Progress bars, status badges, download trigger; no confetti or in-app preview | **PeerDrop Deficit (Low)**: Lacks polished celebratory feedback and media previews. |
| **24** | **Satellite Tool Bridges** | Shared IndexedDB bridge (`VGO_BRIDGE_DB`) auto-mounting `/imgtopdf` outputs | Standalone application; no external tool bridges | **PeerDrop Deficit (Low)**: Future ecosystem expansion opportunity. |

---

## 6. PeerDrop Gap Analysis

### 6.1 Critical Functional & Technical Gaps

#### Gap 1: Absence of Text & Clipboard Sharing (Severity: CRITICAL)
- **Problem**: PeerDrop only transfers files. Users frequently need to transfer OTP codes, URLs, passwords, or short text snippets between phones and computers without creating and transferring text files.
- **Root Cause**: The DataChannel protocol types (`protocol-types.ts`) define only file-centric messages (`FILE_OFFER`, `FILE_ACCEPT`, `BLOCK_BEGIN`, `DATA`, `BLOCK_END`). There are no schemas or UI components for text streams.

#### Gap 2: Direct STUN-Only Network Routing & Symmetric NAT Failure (Severity: HIGH)
- **Problem**: When devices connect across different 4G/5G mobile carriers or strict corporate firewalls, STUN cannot resolve direct peer endpoints. Transfers fail to establish an ICE connection (`iceConnectionState: "failed"`).
- **Root Cause**: `src/server/Program.cs` explicitly rejects `turn:` and `turns:` schemes, and the backend lacks a dynamic TURN credential generation service.

#### Gap 3: High-Friction Asymmetric Pairing Workflow (Severity: HIGH)
- **Problem**: PeerDrop requires the room creator (host) to manually accept each guest request via a confirmation modal with a visual 6-character hex verification reference (derived from 3 random bytes, e.g. `A7B2C1`). When a user is transferring files between their own phone and laptop, this requirement introduces unnecessary friction.
- **Root Cause**: `SessionRegistry.cs` enforces a strict two-step handshake (`POST /api/join-requests` followed by `POST /api/sessions/{id}/requests/{requestId}/approve`).

#### Gap 4: Mobile Background Disconnections Due to Screen Sleep (Severity: HIGH)
- **Problem**: When transferring large files on mobile devices, the operating system dims and locks the screen after 30–60 seconds, suspending WebSockets and terminating WebRTC DataChannels.
- **Root Cause**: PeerDrop does not implement the Screen Wake Lock API (`navigator.wakeLock`).

#### Gap 5: In-App Browser Failures on Social Media Links (Severity: MEDIUM)
- **Problem**: Users opening PeerDrop pairing links from Zalo, Facebook Messenger, or Instagram encounter broken file downloads and camera permission denials due to webview sandbox restrictions.
- **Root Cause**: PeerDrop does not inspect the User-Agent for embedded webviews or display fallback instructions.

#### Gap 6: 32-File Batch Ceiling & Mobile Directory Selection (Severity: MEDIUM)
- **Problem**: PeerDrop caps batch transfers at 32 files (`BATCH_MAX_FILES = 32`). Furthermore, batch transfers rely on `showDirectoryPicker()`, which is unsupported on iOS Safari and mobile Chrome.
- **Root Cause**: The batch transfer controller enforces a hard-coded limit of 32 files and assumes desktop directory handle availability.

---

## 7. Actionable Adjustment Recommendations & Roadmap

To achieve full feature parity with VGO QuickClip Pro while maintaining PeerDrop's architectural integrity, the following three-phase implementation roadmap is recommended.

```
                      IMPLEMENTATION ROADMAP FOR PEERDROP
┌─────────────────────────────────────────────────────────────────────────────┐
│ PHASE 1: HIGH PRIORITY / QUICK WINS (Estimated Effort: 1-2 Sprints)          │
│ - Text & Clipboard Sharing Channel (DataChannel schema, UI card, 1-click)   │
│ - Screen Wake Lock API Manager (Prevent mobile sleep during transfer)       │
│ - In-App Browser Detection Banner (Zalo, Facebook, Instagram)               │
│ - Celebratory Confetti, Haptics & Whitelisted Safe Previews                 │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ PHASE 2: CORE INFRASTRUCTURE UPGRADES (Estimated Effort: 2-3 Sprints)       │
│ - Coturn Dynamic TURN Relay Endpoint (/api/turn-credentials, HMAC, 30m TTL) │
│ - Relay Quota Guard (300 MB ceiling on TURN routes)                         │
│ - Streamlined "Quick-Pair" Mode (Optional 1-click pairing bypass)           │
│ - Mobile Batch Fallback (Sequential download without DirectoryPicker)       │
│ - GPU Throttling Mitigation (.transferring CSS class)                       │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ PHASE 3: ADVANCED SCALING & ECOSYSTEM (Estimated Effort: 2-3 Sprints)       │
│ - Scaling Batch Limit from 32 to 1,000+ Files (Pre-flight manifest chunking) │
│ - 0-Byte Cloud File Detection (Filter un-downloaded iCloud/Google Photos)   │
│ - Tab Replacement Guard (CLIENT_KEY anti-split-brain protection)            │
│ - Satellite Tool Integration (Image-to-PDF / Document Utilities)            │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

### 7.1 Phase 1: High Priority / Quick Wins

#### 7.1.1 Implementation Specification: Text & Clipboard Sharing Channel
PeerDrop will introduce a dedicated text-sharing protocol over the existing `peerdrop-data` WebRTC DataChannel without interfering with binary file streaming.

##### Protocol Message Schemas (`src/web/src/features/transfer/protocol-types.ts`)
```typescript
// New Control Message Types for Text Sharing
export type TextOfferMessage = {
  type: 'TEXT_OFFER';
  textId: string;       // Cryptographic UUIDv4
  totalChars: number;   // Character count (max 6,000,000)
  totalParts: number;   // Number of 12KB chunks
  timestamp: number;
};

export type TextChunkMessage = {
  type: 'TEXT_CHUNK';
  textId: string;
  partIndex: number;    // 0-based chunk index
  payload: string;      // UTF-16 surrogate-safe text slice
};

export type TextAckMessage = {
  type: 'TEXT_ACK';
  textId: string;
  success: boolean;
};
```

##### Chunking & Surrogate Safety Logic (`src/web/src/features/transfer/text-transfer.ts`)
```typescript
const TEXT_PART_SIZE = 12_000;
const TEXT_MAX_CHARS = 6_000_000;

export function sliceTextSafely(text: string): string[] {
  if (text.length > TEXT_MAX_CHARS) {
    throw new Error(`Text exceeds maximum allowed capacity of ${TEXT_MAX_CHARS} characters.`);
  }

  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = i + TEXT_PART_SIZE;
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      // If boundary lands on a high surrogate, back off 1 character
      if (code >= 0xD800 && code <= 0xDBFF) {
        end--;
      }
    }
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}
```

##### Frontend Component: `TextShareCard.tsx`
- **Sender View**: Multi-line textarea with character counter, "⚡ Gửi văn bản" button, and validation alerts.
- **Receiver View**: Emerald monospaced card (`font-mono text-emerald-400 bg-slate-900 border border-emerald-500/30`), haptic vibration on receipt (`navigator.vibrate(120)`), and dual-mode 1-click clipboard copy (`navigator.clipboard.writeText` with `<textarea>` fallback).

---

#### 7.1.2 Implementation Specification: Mobile Screen Wake Lock Manager
Prevents mobile screen timeout during file transfers.

##### Utility: `src/web/src/features/device/wake-lock.ts`
```typescript
export class WakeLockManager {
  private sentinel: WakeLockSentinel | null = null;
  private shouldLock = false;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.shouldLock) {
        this.request();
      }
    });
  }

  public async acquire(): Promise<boolean> {
    this.shouldLock = true;
    return this.request();
  }

  private async request(): Promise<boolean> {
    if (!('wakeLock' in navigator)) return false;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  public release(): void {
    this.shouldLock = false;
    if (this.sentinel) {
      this.sentinel.release().catch(() => {});
      this.sentinel = null;
    }
  }
}

export const wakeLockManager = new WakeLockManager();
```
- **Lifecycle Hooks**: `acquire()` is called when a file or batch transfer starts; `release()` is called on completion, cancellation, or error.

---

#### 7.1.3 Implementation Specification: In-App Browser Warning Banner
Detects embedded webviews and directs users to native browsers.

##### Component: `src/web/src/features/device/InAppBrowserBanner.tsx`
```tsx
import React, { useSyncExternalStore } from 'react';

const IN_APP_REGEX = /Zalo|FBAN|FBAV|FB_IAB|\bLine\/|Instagram|; wv\)/i;

function subscribe() { return () => {}; }
function getSnapshot() {
  return typeof navigator !== 'undefined' && IN_APP_REGEX.test(navigator.userAgent);
}

export const InAppBrowserBanner: React.FC = () => {
  const isInApp = useSyncExternalStore(subscribe, getSnapshot, () => false);
  if (!isInApp) return null;

  return (
    <div className="bg-amber-500/20 border-b border-amber-500/40 px-4 py-3 text-amber-200 text-sm flex items-center gap-3">
      <span className="text-xl">⚠️</span>
      <p className="flex-1">
        Bạn đang mở bằng trình duyệt tích hợp (Zalo/Facebook). Để không bị lỗi kết nối hoặc quét QR, hãy bấm dấu <strong>⋮</strong> hoặc <strong>…</strong> ở góc màn hình rồi chọn <strong>"Mở bằng trình duyệt"</strong> (Chrome / Safari).
      </p>
    </div>
  );
};
```

---

#### 7.1.4 Implementation Specification: Celebratory Feedback & Safe Previews
1. **Confetti & Haptics**: On batch completion, invoke `canvas-confetti` (2,500ms duration) and dispatch `navigator.vibrate(300)`.
2. **Safe Previews**: For verified files matching `/^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|wav|ogg)|application\/pdf|text\/plain)/i`, render an in-browser preview modal. Exclude all executable and script MIME types.

---

### 7.2 Phase 2: Core Infrastructure Upgrades

#### 7.2.1 Implementation Specification: Coturn Dynamic TURN Relay Integration
To resolve symmetric NAT traversal failures, PeerDrop will provision dynamic, time-limited TURN credentials via Coturn.

##### Backend Endpoint: `src/server/Features/Turn/TurnCredentialsEndpoint.cs`
```csharp
public static class TurnCredentialsEndpoint
{
    public static void MapTurnEndpoint(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/turn-credentials", (IConfiguration config, HttpContext context) =>
        {
            var secret = config["PeerDrop:TurnSecret"];
            var turnServer = config["PeerDrop:TurnServer"]; // e.g. "turn.peerdrop.io:3478"
            if (string.IsNullOrEmpty(secret) || string.IsNullOrEmpty(turnServer))
            {
                return Results.NotFound(new { error = "TURN relay not configured on this server." });
            }

            var ttlSeconds = 1800; // 30 minutes
            var expiry = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + ttlSeconds;
            var username = $"{expiry}:peerdrop_user";
            
            using var hmac = new HMACSHA1(Encoding.UTF8.GetBytes(secret));
            var hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(username));
            var credential = Convert.ToBase64String(hash);

            return Results.Ok(new
            {
                username,
                credential,
                ttlSeconds,
                urls = new[]
                {
                    $"stun:{turnServer}",
                    $"turn:{turnServer}?transport=udp",
                    $"turn:{turnServer}?transport=tcp"
                }
            });
        }).RequireActorAuthentication();
    }
}
```

##### Client-Side Route Inspection & 300MB Ceiling
```typescript
export async function inspectConnectionRoute(pc: RTCPeerConnection): Promise<'LAN' | 'P2P' | 'TURN'> {
  const stats = await pc.getStats();
  for (const report of stats.values()) {
    if (report.type === 'candidate-pair' && report.state === 'succeeded') {
      const local = stats.get(report.localCandidateId);
      const remote = stats.get(report.remoteCandidateId);
      if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') {
        return 'TURN';
      }
      if (local?.candidateType === 'host' && remote?.candidateType === 'host') {
        return 'LAN';
      }
      return 'P2P';
    }
  }
  return 'P2P';
}
```
- If the evaluated route is `TURN` and the transfer batch aggregate exceeds 300 MB, the sender blocks the offer and displays a bandwidth quota advisory.

---

#### 7.2.2 Implementation Specification: Streamlined "Quick-Pair" Symmetrical Mode
Add an optional session configuration flag: `DirectJoinEnabled: true`.
- When enabled, guests submitting a matching room code join the session immediately without requiring manual host approval.
- High-security enterprise environments can retain the existing Owner Approval workflow with visual 6-character hex verification references (derived from 3 random bytes, e.g. `A7B2C1`).

---

#### 7.2.3 Implementation Specification: Mobile-Compatible Batch Export
For mobile browsers lacking `window.showDirectoryPicker`:
1. Check `aggregateSize > 500 MB`. If exceeded, display an alert regarding mobile browser RAM limits.
2. Stream incoming chunks into OPFS storage.
3. Upon batch completion, trigger sequential file downloads using synthetic `<a>` elements with short pauses between files, allowing mobile OS download managers to process them cleanly.

---

#### 7.2.4 Implementation Specification: GPU Throttling Mitigation (`.transferring`)
During active DataChannel transfers, append class `.transferring` to `document.body` to disable backdrop-blur filters, CSS animations, and transitions, maximizing available CPU/GPU throughput on mobile devices.

---

### 7.3 Phase 3: Advanced Scaling & Ecosystem Integrations

#### 7.3.1 Implementation Specification: High-Volume Batches (10,000 Files) & 0-Byte Filtering
1. **0-Byte Cloud File Detection**: Pre-flight checks identify files with `size === 0` (un-downloaded iCloud or Google Photos stubs) and prompt the user to download them to device storage before sending.
2. **Chunked Batch Offer Handshake**: For batches with thousands of files, slice the `BATCH_OFFER` manifest into 36 KB JSON chunks to avoid exceeding DataChannel buffer limits.

---

#### 7.3.2 Implementation Specification: Anti-Split-Brain Tab Protection (`CLIENT_KEY`)
Generate a unique 24-character Base62 `CLIENT_KEY` in `sessionStorage`. When a new tab connects to an active room with the same `CLIENT_KEY`, emit a `Replaced()` SignalR event to the prior tab, cleanly terminating its WebRTC connection and preventing split-brain state conflicts.

---

#### 7.3.3 Implementation Specification: Satellite Tool Integrations (Image-to-PDF Bridge)
Establish an IndexedDB bridge (`PEERDROP_BRIDGE_DB`) allowing companion web utilities (such as Image-to-PDF or format converters) to stage files directly into PeerDrop's outbound transfer queue.

---

## 8. Compliance, Security & Privacy Verification

### 8.1 End-to-End Encryption (E2EE) & DTLS Architecture
Both VGO QuickClip Pro and PeerDrop operate as pure technical intermediaries:
- Signaling servers negotiate metadata only; application data payloads travel exclusively through WebRTC SCTP DataChannels encrypted via DTLS 1.2 / 1.3 with AES-128-GCM or AES-256-GCM cipher suites.
- Neither server operators nor network eavesdroppers can inspect, capture, or store transferred file contents or text messages.

### 8.2 Cryptographic Integrity Superiority of PeerDrop
While VGO relies on transport-level SCTP CRC32 checksums, PeerDrop enforces an additional cryptographic integrity layer:
- Pre-computed full-file SHA-256 manifests.
- 1 MiB chunk SHA-256 verification using streaming Web Workers (`@noble/hashes`).
- Zero-copy writes to OPFS `FileSystemSyncAccessHandle` backed by durable IndexedDB journals.
- PeerDrop is invulnerable to subtle disk corruption or mid-flight memory mutations, making it suitable for mission-critical software distribution and archival storage.

### 8.3 Regulatory Compliance Alignment
The proposed parity architecture satisfies major international and local regulatory standards:
1. **GDPR / CCPA / HIPAA**: Conforms to zero-knowledge processing and ephemeral data lifecycle requirements. Data is never persisted on intermediary cloud servers.
2. **Vietnamese Cybersecurity & Data Protection Laws**:
   - Law on Cybersecurity 2018 (Luật An ninh mạng).
   - Law on Electronic Transactions 2023 (Luật Giao dịch điện tử).
   - Decree 13/2023/ND-CP on Personal Data Protection.
   - Decree 147/2024/ND-CP on the management, provision, and use of internet services and online information.
   - Because PeerDrop acts strictly as a direct peer-to-peer technical conduit without cloud storage of user files or personal communications, it complies fully with statutory data localization and ephemeral transit provisions.

---

## 9. Conclusion
By implementing the three-phase engineering roadmap detailed in this report, PeerDrop will achieve full feature and UX parity with VGO QuickClip Pro—gaining instant text/clipboard sharing, resilient TURN relay fallback, streamlined mobile workflows, and frictionless pairing—while maintaining its architectural advantages in cryptographic integrity, crash-safe block resumption, and OPFS storage durability.
