# PeerDrop — System Architecture

> Technical architecture covering PeerDrop's control plane, pairing, authentication, WebRTC DataChannel protocol, durable OPFS storage, batch transfers, security hardening, and deployment model.

- **Role:** Primary architecture reference for contributors and reviewers.
- **Decisions:** Specific design tradeoffs and historical engineering records live under [Architecture Decision Records](../adr/README.md).

## Table of Contents

- [1. Purpose and Design Baseline](#1-purpose-and-design-baseline)
- [2. Goals, Scope, and Non-Goals](#2-goals-scope-and-non-goals)
- [3. Architecture Choices](#3-architecture-choices)
- [4. High-Level Architecture](#4-high-level-architecture)
- [5. C4 Container View](#5-c4-container-view)
- [6. Technology Stack](#6-technology-stack)
- [7. Authentication, Authorization, and Threat Model](#7-authentication-authorization-and-threat-model)
- [8. Session Lifecycle and Signaling Contract](#8-session-lifecycle-and-signaling-contract)
- [9. ICE, STUN, and Optional TURN Relay Policy](#9-ice-stun-and-optional-turn-relay-policy)
- [10. File Identity and Transfer Protocol](#10-file-identity-and-transfer-protocol)
- [11. Durable Storage and Crash-Safe Resume](#11-durable-storage-and-crash-safe-resume)
- [12. File Completion and Export Behavior](#12-file-completion-and-export-behavior)
- [13. Sequence Diagrams](#13-sequence-diagrams)
- [14. Local Development and Network Topologies](#14-local-development-and-network-topologies)
- [15. Reliability, Observability, and Errors](#15-reliability-observability-and-errors)
- [16. Bottlenecks and Scalability](#16-bottlenecks-and-scalability)

## 1. Purpose and Design Baseline

PeerDrop transfers files and text directly between two paired browsers over WebRTC `RTCDataChannel`s—across a local network or over the internet when ICE establishes a route. The ASP.NET Core backend acts strictly as a control plane; it never receives, caches, or stores file bytes.

### Core Architectural Properties

| Aspect | Design Choice |
| --- | --- |
| Peers | Exactly two browser actors (`owner` and `guest`) per paired session |
| Pairing Code | 5 uppercase Crockford Base32 characters (`K7M4P`), generated via CSPRNG |
| Signaling | ASP.NET Core SignalR (`Hub<IPeerClient>` + `IHubFilter`) |
| Connectivity | Direct WebRTC ICE with configurable `stun:`/`stuns:` servers and optional `compose.turn.yaml` `coturn` relay |
| Size Limit | No arbitrary file-size cap for direct P2P; TURN-relayed routes enforce a 300 MiB guard (`RELAY_MAX_BYTES`) |
| Resume | Persistent across reload or browser restart when local OPFS/IndexedDB state remains valid |
| Authentication | Accountless ephemeral 256-bit CSPRNG actor cookies (`__Host-peerdrop` on HTTPS) plus owner consent |
| Control-Plane Independence | Approved in-flight file transfers finish on a healthy DataChannel even if control-plane credentials expire or the backend restarts |
| Server Storage | Bounded in-memory registry (`ConnectionTracker`, `NegotiationCoordinator`, `PermitIssuer`, `SlidingWindowBudget`) |
| Execution & Transport | Foreground active transfers over a reliable, ordered DataChannel |

## 2. Goals, Scope, and Non-Goals

Core capabilities:

- Ephemeral actor authentication, session creation, QR/code sharing, optional quick-pair, and owner approval.
- Strict origin, CSRF, rate-limit, and single-use permit enforcement across HTTP and SignalR.
- Direct WebRTC negotiation with trickle ICE, ICE restart recovery, and live route inspection.
- Receiver consent before writing, bounded memory framing, worker-isolated OPFS block commits, incremental SHA-256 verification, crash-safe resume, ordered batches (up to 1,024 entries), text snippets, and direct folder or browser download export.

Explicitly out of scope for the current architecture:

- User accounts, contact lists, or multi-party (3+ peer) mesh rooms.
- Server-side file upload fallback or distributed multi-node session clustering.
- Service worker offline caching or background/locked-screen mobile transfer guarantees.

Failure conditions that remain unacceptable by design:

- Buffering entire files in JS memory or allowing queues to grow with file size.
- Accepting peers solely on a guessed `sessionId` or relaying SDP/ICE before owner approval.
- Resuming from unverified OPFS prefixes or mismatched source files.
- Silencing storage/export errors or deleting verified partials before user export confirmation.

## 3. Architecture Choices

PeerDrop uses a modular monolith ASP.NET Core 10 + SignalR backend paired with a React 19 + TypeScript single-page application calling browser WebRTC, OPFS, IndexedDB, and File System Access APIs directly. Using SignalR (`Hub<IPeerClient>`) provides automatic transport negotiation, strongly-typed client callbacks, keepalive pings, and clean cookie integration without microservices or custom WebSocket framing boilerplate.

## 4. High-Level Architecture

```mermaid
flowchart TB
    A[Browser A: PeerDrop web app]
    B[Browser B: PeerDrop web app]
    API[ASP.NET Core API: pairing, auth, CSRF, rate limits]
    HUB[SignalR Hub: SDP, ICE, permits, attempt tracking]
    MEM[(In-memory bounded registry)]
    STUN[Configured STUN / optional TURN endpoint]
    LOCAL[(Receiver storage: OPFS worker + IndexedDB journal)]
    A <-->|HTTPS: create, approve, reconnect| API
    B <-->|HTTPS: join, reconnect| API
    A <-->|Authenticated signaling| HUB
    B <-->|Authenticated signaling| HUB
    API --- MEM
    HUB --- MEM
    A <-.->|ICE connectivity checks| STUN
    B <-.->|ICE connectivity checks| STUN
    A <-->|WebRTC DTLS DataChannel: metadata, binary frames, ACK| B
    B --- LOCAL
```

- **Control Plane (`src/server`)**: Creates sessions, issues/verifies actor credentials, enforces per-IP/per-actor/per-session rate budgets, brokers approvals and single-use transfer permits, and relays bounded SDP/ICE payloads.
- **Data Plane (`src/web`)**: Performs source manifest preparation, WebRTC negotiation, block framing, credit/backpressure flow control, OPFS persistence, SHA-256 verification, and local export entirely inside the paired browsers.

## 5. C4 Container View

```mermaid
flowchart LR
    UA[Person A]
    UB[Person B]
    subgraph SYSTEM[PeerDrop]
      SPA[Web application: React / TypeScript]
      BACKEND[ASP.NET Core + SignalR server]
    end
    subgraph DA[Device A]
      BA[Browser instance A]
      SRC[(Source files)]
    end
    subgraph DB[Device B]
      BB[Browser instance B]
      DEST[(OPFS partial files + IndexedDB metadata)]
      FILES[(Saved user files)]
    end
    ST[External STUN / optional coturn]
    UA --> BA
    UB --> BB
    SPA -->|Same-origin app loaded on both devices| BA
    SPA --> BB
    BA <-->|HTTPS / SignalR| BACKEND
    BB <-->|HTTPS / SignalR| BACKEND
    SRC --> BA
    BA <-->|DTLS-protected WebRTC DataChannel| BB
    BA -.-> ST
    BB -.-> ST
    BB --> DEST
    DEST -->|Verified export stream| FILES
```

| Container / Component | Responsibilities | Explicitly Excluded |
| --- | --- | --- |
| Web application (`src/web`) | Pairing UI, QR encode/scan, consent prompts, WebRTC peer controller, transfer/batch state machines, OPFS/export adapters | Treating UI state as server authorization |
| ASP.NET Core server (`src/server`) | Forwarded headers, CSP/HSTS headers, per-IP rate limiting, cookie auth, SignalR signaling, permit issuance, OpenTelemetry & Prometheus metrics | Storing file bytes, file hashes, or chunk lists |
| In-memory registry | Actors, sessions, pending requests, connection bindings, attempt generations | Persistent cross-restart resume state |
| STUN / optional TURN | ICE address discovery and optional TURN relay (`compose.turn.yaml`) | PeerDrop session authentication or file storage |
| Browser OPFS + IndexedDB | Partial `.partial` blocks via `FileSystemSyncAccessHandle`, manifests, checkpoints, block hashes | Authorizing server sessions |

## 6. Technology Stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Frontend UI | React 19, TypeScript 7.0.2, Vite 8 | Lazy-loaded routes/modals keep the initial entry bundle <= 350 KB |
| Frontend Lint & Test | Oxlint (`--type-aware`, `jsx-a11y`), Prettier, Vitest 5 (`node` + `jsdom`), Playwright | Coverage thresholds and bundle budget enforced in CI |
| Backend | ASP.NET Core 10, SignalR, OpenTelemetry | `ValidateOnStart` options, Roslyn analyzers (`TreatWarningsAsErrors`), xUnit v3 |
| P2P Transport | Native `RTCPeerConnection` + single reliable ordered `RTCDataChannel` | Direct browser DTLS encryption, binary `ArrayBuffer` framing |
| Browser Persistence | Dedicated OPFS Web Worker + IndexedDB journal + Web Locks | Non-blocking I/O with explicit `flush()` before checkpoint ACK |
| Hashing & QR | WebCrypto (`SubtleCrypto` per-block), `@noble/hashes` (incremental full-file), `qrcode`, `jsqr` | Local QR encode/decode without external services |
| Container Runtime | Digest-pinned `mcr.microsoft.com/dotnet/aspnet:10.0.15-noble-chiseled` | Non-root, read-only rootfs, `cap_drop: ALL`, CLI `--healthcheck` |

## 7. Authentication, Authorization, and Threat Model

### 7.1 Trust Model and Identity

PeerDrop authenticates ephemeral browser actor sessions rather than user accounts or hardware identities. Device labels are untrusted display strings capped at 64 UTF-16 code units and rendered strictly as text.

### 7.2 Credentials, Cookies, and Invitations

- `POST /api/actor` issues a CSPRNG 256-bit credential token stored in an `HttpOnly`, `SameSite=Strict`, `Path=/` cookie (`__Host-peerdrop` with `Secure` over HTTPS).
- Server registries store SHA-256 verifiers rather than raw tokens.
- Short pairing codes (5 Crockford Base32 characters) never contain cookies or credentials and are bound to owner-controlled approval (`directJoin` opt-in quick pair or explicit request reference confirmation). Invitations are invalidated atomically upon pairing acceptance or refresh.

### 7.3 HTTP and Hub Pipeline Security

```text
HTTP Request -> ForwardedHeaders -> SecurityHeaders (CSP/HSTS/nosniff) -> ExceptionHandler (ProblemDetails + code)
             -> RateLimiter (per-IP/actor) -> StaticFiles -> Authentication -> OriginAndCsrf -> Authorization -> Endpoints / PeerHub
```

- All `/api` and `/hubs` routes validate exact `PublicOrigin` host/scheme/origin (handling reverse-proxy headers only from configured `TrustedProxies`).
- Mutating HTTP endpoints enforce `X-CSRF-TOKEN` header matching via ASP.NET Core Antiforgery.
- `PeerHub` runs an `IHubFilter` (`PeerHubErrors`) mapping `DomainException` codes cleanly and checking live membership, session expiry, attempt generation, and message caps (`96 KB`) on every invocation.
- Every browser response sets strict `Content-Security-Policy` (`script-src 'self'`, `frame-src blob:`, `object-src 'none'`, `frame-ancestors 'none'`). Untrusted media previews render text via escaped `<pre>` (size-capped) and PDFs via newly constructed `application/pdf` Blobs (see [ADR 0005](../adr/0005-csp-and-safe-media-preview.md)).

### 7.4 Resume Boundaries

Local OPFS/IndexedDB journals hold no server credentials. If a server restarts or session expires, browsers pair anew with fresh credentials and explicit consent before matching `transferId` and immutable manifests during resume.

## 8. Session Lifecycle and Signaling Contract

```mermaid
stateDiagram-v2
    [*] --> WaitingForPeer
    WaitingForPeer --> Paired: owner approves guest (or directJoin)
    Paired --> Negotiating: begin attempt
    Negotiating --> Connected: DataChannel open
    Negotiating --> ConnectionFailed: ICE failed or timeout
    ConnectionFailed --> Negotiating: user retries
    Connected --> Recovering: transient disconnect
    Recovering --> Connected: ICE restart succeeds
    Recovering --> ConnectionFailed: retry budget exhausted
    Connected --> Paired: transfer complete
    WaitingForPeer --> Closed: expired or owner closed
    Paired --> Closed: expired or owner closed
    ConnectionFailed --> Closed: expired or owner closed
    Closed --> [*]
```

Default server session lifetimes (`PeerDrop:Sessions`) and rate/capacity limits (`PeerDrop:Limits`, all validated via `ValidateOnStart`):

- Invitation TTL: 10 minutes (`PeerDrop:Sessions:InvitationTtl`; `RefreshInvitation` issues a fresh code and clears stale requests).
- Pending join request TTL: 60 seconds (`PeerDrop:Sessions:PendingTtl`); max 3 pending requests per session (`PeerDrop:Limits:MaxPendingPerSession`).
- Actor cap: bounded active actors, sessions, bindings, and rate-limiter keys with periodic sweep (`PeriodicTimer`).
- Credential lifetime: 24 hours with active sliding renewal.
- DataChannel keepalive (`keepalive.ts`): 15s `PING`/`PONG` heartbeat with tab suspension tolerance (`visibilitychange`/`resume`) and 45s active-tick silence timeout so sleeping mobile tabs do not spuriously drop healthy channels.

### Control-Plane Loss During Active Transfers

If a DataChannel has already been authorized and accepted, in-flight file transfers finish independently of signaling outages or session expiry. New file/batch offers, ICE restarts, and resume offers require a live authenticated control session and fresh server permits. Explicit user close sends `CANCEL` over the DataChannel if open and closes transport immediately.

## 9. ICE, STUN, and Optional TURN Relay Policy

- `GET /api/connection-config` returns authenticated `iceServers` built from configured `stun:`/`stuns:` URLs plus optional HMAC-SHA1 time-limited TURN credentials (`TurnOptions`).
- When TURN is enabled (`compose.turn.yaml` or `PeerDrop__Turn__*`), `TurnOptionsValidator` rejects loopback/default/weak (`< 32` chars) secrets on startup.
- Client `transfer-controller.ts` checks `getRoute()` before offering files over `TURN` and rejects files above `300 MiB` (`RELAY_MAX_BYTES` in `transfer-types.ts`) with `RELAY_LIMIT_EXCEEDED` to protect relay bandwidth.

## 10. File Identity and Transfer Protocol

Transfer Protocol v2 runs over a single ordered, reliable `RTCDataChannel`:

| Message | Purpose |
| --- | --- |
| `HELLO` / `ACCEPT_PROTOCOL` | Protocol version `2`, `maxMessageBytes`, integrity block size (`1 MiB`) |
| `FILE_OFFER` | Immutable file manifest (`transferId`, `size`, `fastFingerprint`, optional `fullFileSha256`) + permit ID |
| `FILE_ACCEPT` / `FILE_REJECT` | Receiver consent and initial credit window (`8 MiB`) |
| `RESUME_OFFER` / `RESUME_ACCEPT` | Receiver recovered checkpoint offer and sender source validation reply |
| `RESUME_AVAILABLE` | Proactive announcement of unfinished recoverable transfers upon pairing |
| `BLOCK_BEGIN` / binary `DATA` / `BLOCK_END` | Fixed binary header (`transferId`, `epoch`, `blockIndex`, `offset`) + per-block SHA-256 |
| `CHECKPOINT_ACK` | Advances sender `durableOffset` and replenishes receiver credit window |
| `TRANSFER_PROGRESS` | Display telemetry; never advances durable credit or checkpoints |
| `FILE_END` / `FILE_VERIFIED` | Final full-file SHA-256 verification handshake |
| `PAUSE` / `CANCEL` / `ERROR` | Flow control and structured terminal failure codes |
| Batch & Text envelopes | Coordinated multi-file batch sequencing (`batchId`) and text share (`textId`) |

## 11. Durable Storage and Crash-Safe Resume

For each 1 MiB integrity block on the receiver (`opfs-worker.ts` + `journal.ts`):

1. Reassemble frames inside `ReceiveBlock` and verify block length + WebCrypto SHA-256 digest.
2. Acquire transfer Web Lock and write block bytes in the OPFS worker, retrying short writes.
3. Call `FileSystemSyncAccessHandle.flush()` to commit bytes to browser OPFS storage.
4. Commit the block record and updated `durableOffset` in one IndexedDB transaction.
5. Emit `CHECKPOINT_ACK` to grant fresh sender credit.

On recovery, `recovery.ts` verifies the contiguous prefix against stored block hashes and truncates any uncommitted tail before emitting `RESUME_OFFER`.

## 12. File Completion and Export Behavior

1. **Stream-to-directory (`showDirectoryPicker`)**: When supported, verified files stream directly from OPFS handles to the chosen directory before closing and cleaning up temporary OPFS state.
2. **Browser download fallback**: Creates streamed download links with bounded active URL leases and keeps the verified OPFS copy until the user explicitly confirms save completion (`ExportPending` -> `Saved`).

## 13. Sequence Diagrams

### 13.1 Pairing and Approval

```mermaid
sequenceDiagram
    actor Owner
    participant A as Owner Browser
    participant S as Server / SignalR
    participant B as Guest Browser
    actor Guest
    Owner->>A: Create Session
    A->>S: POST /api/actor + POST /api/sessions
    S-->>A: Session + 5-char Invitation
    Guest->>B: Enter code / scan QR
    B->>S: POST /api/actor + POST /api/join-requests
    alt quick pair disabled
      S-->>B: Pending + request reference
      S-->>A: JoinRequested
      Owner->>A: Approve request
      A->>S: POST /api/sessions/{id}/requests/{reqId}/approve
    end
    S-->>A: SessionChanged (paired)
    S-->>B: SessionChanged (paired)
```

### 13.2 Block Transfer and Verification

```mermaid
sequenceDiagram
    participant S as Sender Pipeline
    participant R as Receiver Pipeline
    participant W as OPFS + IndexedDB Worker
    S->>R: FILE_OFFER (manifest + permitId)
    R-->>S: FILE_ACCEPT (durableOffset=0, creditBytes)
    loop Each 1 MiB block within credit window
      S->>R: BLOCK_BEGIN + DATA binary frames + BLOCK_END
      R->>W: Write block + flush() + IndexedDB transaction
      W-->>R: Checkpoint durableOffset
      R-->>S: CHECKPOINT_ACK + creditBytes
    end
    S->>R: FILE_END (fullFileSha256)
    R->>W: Full-file SHA-256 verification
    R-->>S: FILE_VERIFIED
```

## 14. Local Development and Network Topologies

- **Local Development**: `scripts/Start-Local.ps1` launches Kestrel on `http://127.0.0.1:5080` behind Vite on `:5173` (with HTTP or trusted local HTTPS certificates) forwarding `/api`, `/health`, and WebSocket `/hubs`.
- **Docker Compose**:
  - `compose.yaml`: Hardened chiseled HTTP deployment (`read_only: true`, `cap_drop: ALL`, `no-new-privileges`, `--healthcheck`).
  - `compose.https.yaml`: Mounts `localhost.crt` + `localhost.key` read-only for direct TLS.
  - `compose.turn.yaml`: Attaches `coturn` relay with required `PEERDROP_TURN_SERVER` and 32+ char `PEERDROP_TURN_SECRET`.

## 15. Reliability, Observability, and Errors

- **Health Endpoints**: `/health/live` (process liveness) and `/health/ready` (`{ "service": "PeerDrop", "instanceId": "..." }`, checks registry & hosted cleanup health). `/health/diag` is mapped only in `Development` and `Testing`.
- **Metrics & Telemetry**: OpenTelemetry `Meter("PeerDrop")` tracks `peerdrop.sessions.active`, `peerdrop.bindings.active`, `peerdrop.ratelimit.rejected`, and `peerdrop.notifications.timeout` alongside ASP.NET Core / SignalR metrics and optional OTLP export.
- **Structured Error Codes**: Unhandled exceptions return RFC 7807 `ProblemDetails` preserving the API `code` contract (`SESSION_EXPIRED`, `RATE_LIMITED`, `INVITATION_INVALID`, etc.) with JSON console logging in Production.

## 16. Bottlenecks and Scalability

- **Data Path**: Bounded by sender uplink, WebRTC congestion control, mobile OPFS write/hash throughput, and browser storage quota—never by server bandwidth.
- **Control Path**: Single-process in-memory registry scales cleanly to hundreds of concurrent sessions per instance within configured `PeerDrop:Limits` caps (`100`–`1400` entries by default). Multi-instance scaling is intentionally omitted until needed.
