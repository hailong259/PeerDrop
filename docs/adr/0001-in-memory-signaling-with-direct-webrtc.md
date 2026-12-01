# ADR 0001: In-Memory SignalR Control Plane with Direct WebRTC DataChannels

- **Status:** Accepted
- **Date:** 2026-11-18

## Context

PeerDrop needs two browsers to pair cleanly, exchange WebRTC session descriptions and ICE candidates safely, and transfer arbitrarily large files or text messages without storing user payload bytes on a server.

## Considered Options

1. **In-memory SignalR modular-monolith control plane with direct DTLS-encrypted WebRTC `RTCDataChannel` transfers.**
2. **Database-backed session store with server-side file relay / blob buffering.**
3. **Stateless REST polling without persistent SignalR control connections.**

## Decision Outcome

Chosen option: **Option 1** — run a single modular-monolith **ASP.NET Core 10** backend hosting an in-memory registry (`ConnectionTracker`, `NegotiationCoordinator`, `PermitIssuer`, `SlidingWindowBudget`) and strongly-typed SignalR hub (`Hub<IPeerClient>` with `IHubFilter`), while keeping file bytes, manifest hashes, and batch progress exclusively on the direct DTLS-encrypted WebRTC `RTCDataChannel` between browsers.

- Authenticate browser actors with ephemeral 256-bit CSPRNG tokens in `HttpOnly`, `SameSite=Strict` cookies (`__Host-peerdrop` over HTTPS), plus same-origin `PublicOrigin` validation and `X-CSRF-TOKEN` checks (HTTP `403 CSRF_REJECTED`) on state-changing HTTP routes.
- Separate control-plane lifetimes from active DataChannel transfers: control-plane expiry or backend restart revokes future offers/negotiations while allowing an already-consented active file on a healthy DataChannel to finish.

### Consequences

- **Pros:** Zero server disk or database storage is required, eliminating server-side file retention and multi-tenant data exposure; strict per-IP/per-actor/per-session budgets (`PeerDrop:Limits` validated on startup) protect the in-memory registry without external state dependencies.
- **Cons:** Sessions are scoped to a single process and do not survive server restarts (peers simply re-pair to resume); horizontal multi-instance scaling without sticky sessions or a backplane is out of scope.
