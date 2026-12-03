# Connection Stability and Route Priority Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement resilient post-pairing connection persistence & automatic recovery (`M1.1`–`M1.7`) and cascaded route prioritization `local network -> internet P2P -> TURN server` (`M2.1`–`M2.5`) on an independent feature branch.

**Architecture:** Preserve the in-memory Control Plane / Data Plane split (ADR 0001) and OPFS/IndexedDB resume (ADR 0002). Keep main-bundle hooks (`usePairingState`, `signalr-client`, `usePeerConnection`, `session-client`) lean within the 350 KB bundle budget while placing staged ICE discovery, candidate buffering, and multi-restart coordination inside lazy-loaded `peer-connection.ts`. Add server-side configurable TURN ports/TLS (`TurnOptions`) and safe auto-STUN derivation (`WebApplicationExtensions.cs`) without disturbing user-supplied `PeerDrop:StunUrls`.

**Tech Stack:** ASP.NET Core 10 / C# (`src/server/`), React 19 / TypeScript (`src/web/`), SignalR, WebRTC (`RTCPeerConnection` / `RTCDataChannel`), xUnit (`tests/PeerDrop.Server.Tests/`), Vitest (`src/web/src/**/*.test.ts*`), Playwright (`src/web/tests/`), Docker test runner (`scripts/Test-Local.ps1`).

**Spec:** `C:\Users\phan.hai.long\.gemini\antigravity\scratch\teamwork\140a640d-d936-4bc0-bee7-e92e17feea4f\.agents\teamwork\orchestrator\SPEC.md`

---

## Global Constraints

- **Isolated branch:** All work occurs on `feat/connection-stability-and-route-priority`; `main` remains untouched.
- **Bundle budget (`scripts/check-bundle-budget.mjs`):** Main bundle `src/web/dist/assets/index-*.js` MUST stay `<= 350.00 KB` (baseline `329.79 KB`). Keep heavy WebRTC logic in lazy-loaded `peer-connection.ts` / `connection-policy.ts`.
- **Lint & typecheck (ADR 0003):** `oxlint --type-aware --deny-warnings src tests`, `tsc -b`, and `prettier --check` must pass with zero warnings.
- **Policy & security contracts:**
  - `/api/connection-config` remains `STUN_ONLY` (never returns `turn:` URLs; `ConnectionConfigurationTests.cs`).
  - `PeerConnectionController` with `allowTurn === false` (default in direct-only tests and `browser-host.ts`) MUST reject `turn:` config with `STUN_ONLY`, reject `typ relay` SDP/ICE with `RELAY_NOT_ALLOWED`, and time out at `INITIAL_ICE_TIMEOUT = 20_000 ms`.
  - `redactDiagnostics` MUST preserve the exact 17 exported keys asserted by `src/web/tests/e2e/connection.spec.ts:89-109`, and `readConnectionDiagnostics(pc)` with default options keeps `scopeViolation: true` on `relay` (`diagnostics.test.ts:81`).
  - `ActorRegistry.Renew` preserves `ActorTtl` expiry behavior (`ActorPolicyTests.cs`, `signaling-outage.spec.ts:137-160`); continuity across 24h is handled by proactive client `api.renew()` without breaking active `TransferController` or `DataChannel`.

## Review Focus

1. **`CREDENTIAL_ROTATED` race during `api.renew()` (`ActorEndpoints.cs:48`):** Server invalidates old SignalR connection before HTTP `/api/actor/renew` responds; if `SignalingClient` sets `invalidated = true` or emits `CredentialInvalidated`, `useTransferEngine` disables `controlUnavailable` permanently and `pairingReducer` leaves a stale error. -> Pinned by Task 1 tests (`signalr-client.test.ts`, `pairing-state.test.ts`).
2. **Mock `expiresAt` in past during unit tests:** Existing tests (`session-client.test.ts:3`) pass past `expiresAt` strings; an unguarded renewal timer must NOT fire immediately when `expiresAt <= now`. -> Pinned by Task 1 tests.
3. **`LOCAL_HEAD_START_MS` vs `end-of-candidates` (`candidate: null`):** If `onicecandidate(null)` fires while `srflx` candidates are buffered for 250ms, sending `null` early causes remote `addIceCandidate(null)` to close gathering and drop P2P `srflx` candidates. -> Pinned by Task 4 tests (`peer-connection.test.ts`).
4. **TURN absent (`404 TURN_NOT_CONFIGURED`) under Direct-First (`M2.1`):** When server has no TURN configured, the 7s `DIRECT_ICE_TIMEOUT` probe must discover TURN is unavailable and let the attempt run the full 20s `INITIAL_ICE_TIMEOUT` without early `ICE_TIMEOUT`. -> Pinned by Task 4 tests (`peer-connection.test.ts`).
5. **Unsafe Route Upgrade (`TURN -> P2P/LAN`) during active transfer or failed direct probe:** Attempting route upgrade while `isTransferring` or leaving a working TURN channel broken when direct probe fails would drop an in-progress transfer. -> Pinned by Task 5 tests (`usePeerConnection` / `peer-connection.test.ts`).

---

### Task 1: Control Plane Resilience — SignalR Fallback, Safe `CREDENTIAL_ROTATED` Renewal, Heartbeat Isolation & Cookie Restore (`M1.1`, `M1.2`, `M1.3`, `M1.6`)

**Files:**
- Modify: `src/web/src/features/pairing/session-client.ts`
- Modify: `src/web/src/features/pairing/signalr-client.ts`
- Modify: `src/web/src/features/pairing/pairing-reducer.ts`
- Modify: `src/web/src/features/pairing/usePairingState.ts`
- Test: `src/web/src/features/pairing/session-client.test.ts`
- Test: `src/web/src/features/pairing/signalr-client.test.ts`
- Create: `src/web/src/features/pairing/usePairingState.dom.test.tsx`

**Interfaces:**
- Produces on `SessionClient`: `readonly isRenewing: boolean`, `onRenewalFailed(listener: () => void): () => void`.
- Produces on `SignalingClient`: omits fixed `WebSockets`-only transport restriction so `@microsoft/signalr` negotiates `WebSockets | ServerSentEvents | LongPolling` (keeping `X-CSRF-TOKEN` header); suppresses `CREDENTIAL_ROTATED` invalidation side-effects while `api.isRenewing` is `true`, restoring clean invalidation if `renew()` fails.
- Produces on `pairingReducer`: `CONNECTION_STATE('connected')` clears transient errors (`NETWORK_ERROR`, `SIGNALING_UNAVAILABLE`, `SIGNALING_ERROR`, `REQUEST_FAILED`, `HEARTBEAT_TIMEOUT`, `CREDENTIAL_ROTATED`).

- [ ] **Step 1: Write failing unit tests for `SessionClient.isRenewing`, `SignalingClient` transport fallback & `CREDENTIAL_ROTATED` handling**

In `src/web/src/features/pairing/session-client.test.ts`, add:
```ts
it('exposes isRenewing during renew and notifies onRenewalFailed on rejection', async () => {
  let resolveRenew!: (res: Response) => void;
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json(actor))
    .mockImplementationOnce(() => new Promise<Response>(r => { resolveRenew = r; }))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetchMock);
  const client = new SessionClient();
  const onFailed = vi.fn();
  client.onRenewalFailed(onFailed);
  await client.bootstrap();

  const p = client.renew();
  expect(client.isRenewing).toBe(true);
  resolveRenew(json({ ...actor, csrfToken: 'c2' }));
  await p;
  expect(client.isRenewing).toBe(false);
  expect(onFailed).not.toHaveBeenCalled();

  await expect(client.renew()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  expect(client.isRenewing).toBe(false);
  expect(onFailed).toHaveBeenCalledOnce();
});
```

In `src/web/src/features/pairing/signalr-client.test.ts`, update `FakeBuilder.withUrl` to capture `(url, options)` into `mockState.withUrlOptions` and add:
```ts
it('allows SignalR transport fallback instead of hardcoding WebSockets only', async () => {
  const client = makeClient();
  await client.start();
  expect(mockState.withUrlOptions?.transport).toBeUndefined();
  expect(mockState.withUrlOptions?.headers).toEqual({ 'X-CSRF-TOKEN': 'csrf-123' });
  await client.dispose();
});

it('ignores CREDENTIAL_ROTATED invalidation while SessionClient is actively renewing', async () => {
  let renewCb: (() => Promise<void>) | undefined;
  const api = {
    csrfToken: 'csrf-123',
    isRenewing: true,
    onRenewed: (cb: () => Promise<void>) => { renewCb = cb; return () => {}; },
    onRenewalFailed: () => () => {}
  } as unknown as SessionClient;
  const client = new SignalingClient(api);
  const onInvalidated = vi.fn();
  client.on('CredentialInvalidated', onInvalidated);

  await client.start();
  await client.observe('11111111-1111-4111-8111-111111111111');
  mockState.handlers.get('CredentialInvalidated')?.('CREDENTIAL_ROTATED');

  expect(onInvalidated).not.toHaveBeenCalled();
  expect(Reflect.get(client, 'invalidated')).toBe(false);
  await renewCb?.();
  expect(client.canSignal).toBe(true);
  await client.dispose();
});
```

- [ ] **Step 2: Run Vitest on `session-client.test.ts` and `signalr-client.test.ts` via Docker Unit runner (or `vitest`) to verify RED**

Run: `pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit` (or target vitest inside container) — confirm new assertions fail with `expected false to be true` / `expected 1 to be undefined`.

- [ ] **Step 3: Implement `SessionClient` renewal state and `SignalingClient` fallback + `CREDENTIAL_ROTATED` guard**

- In `src/web/src/features/pairing/session-client.ts`:
  - Add `private renewing = false;` and `private renewalFailureListeners = new Set<() => void>();`.
  - Expose `get isRenewing() { return this.renewing; }` and `onRenewalFailed(listener: () => void)`.
  - In `renew()`: set `this.renewing = true` in `try { ... } catch (err) { for (const l of this.renewalFailureListeners) l(); throw err; } finally { this.renewing = false; }`.
- In `src/web/src/features/pairing/signalr-client.ts`:
  - Subscribe to `api.onRenewalFailed?.(...)` alongside `api.onRenewed(...)` (optional chaining keeps test mocks without `onRenewalFailed` compatible). On failure after `rotatedDuringRenew`, set `this.invalidated = true`, emit `CredentialInvalidated({ reason: 'CREDENTIAL_ROTATED' })`, and call `void this.stop()`.
  - In `connect()` `.withUrl('/hubs/peer', { headers: { 'X-CSRF-TOKEN': this.api.csrfToken }, withCredentials: true })`: omit `transport` so `@microsoft/signalr` negotiates `WebSockets | ServerSentEvents | LongPolling` automatically.
  - In `CredentialInvalidated` handler: if `reason === 'CREDENTIAL_ROTATED' && this.api.isRenewing`, mark `this.rotatedDuringRenew = true`, `this.clearReconnectTimer()`, `this.authorityValid = false`, `this.state('reconnecting')`, and `return` without setting `this.invalidated = true`, emitting `CredentialInvalidated`, or calling `void this.stop()`. Clear `rotatedDuringRenew = false` in `start()`.

- [ ] **Step 4: Write failing tests for `pairingReducer`, `usePairingState` heartbeat resilience, cookie-only session restore & auto-renew timer**

Create `src/web/src/features/pairing/usePairingState.dom.test.tsx`:
- `clears transient signaling errors when CONNECTION_STATE connected arrives` (including `SIGNALING_ERROR`, `REQUEST_FAILED`, `HEARTBEAT_TIMEOUT`, `CREDENTIAL_ROTATED`).
- `does not dispatch BOOTSTRAP_FAILED or freeze ready state when periodic heartbeat throws transient SIGNALING_UNAVAILABLE`.
- `dispatches SIGNALING_LOST when periodic heartbeat returns SESSION_EXPIRED`.
- `restores paired session via api.getCurrentSession() even when sessionStorage is empty`.
- `schedules api.renew() at 75% of remaining actor TTL when expiresAt is in the future, and does not renew immediately when expiresAt is already past`.

- [ ] **Step 5: Run new tests to verify RED**

Confirm they fail against current `usePairingState.ts` and `pairing-reducer.ts`.

- [ ] **Step 6: Update `pairing-reducer.ts` and `usePairingState.ts`**

- In `src/web/src/features/pairing/pairing-reducer.ts`:
  - Expand `TRANSIENT_ERRORS` set (`NETWORK_ERROR`, `SIGNALING_UNAVAILABLE`, `SIGNALING_ERROR`, `REQUEST_FAILED`, `HEARTBEAT_TIMEOUT`, `CREDENTIAL_ROTATED`) cleared on `CONNECTION_STATE` when `action.state === 'connected'`.
- In `src/web/src/features/pairing/usePairingState.ts`:
  - In bootstrap effect: always call `await api.getCurrentSession(savedSessionId ?? undefined).catch(() => null)` (when `active`), not gated on `if (savedSessionId)`.
  - Schedule actor credential auto-renewal via recursive `setTimeout` (using `Math.min(21_600_000, Math.max(60_000, Math.floor(remainingMs * 0.75)))` only when `Number.isFinite(expiresMs) && remainingMs > 60_000 && typeof api.renew === 'function'`), rescheduling on each successful `renew()` result (`actor.expiresAt`). Clear timer on unmount / reset.
  - In heartbeat `setInterval`: on error, check `const code = errorCodeOf(failure)`. If `code === 'SESSION_EXPIRED' || code === 'NOT_A_MEMBER'`, `clearSavedSessionId(); dispatch({ type: 'SIGNALING_LOST', reason: code })`; if `code === 'UNAUTHENTICATED'`, `dispatch({ type: 'BOOTSTRAP_FAILED', error: code })`; otherwise (transient error) trigger `if (signaling.canSignal) void signaling.probeHeartbeat(sessionId).catch(() => {})` without setting `ready: false` or `BOOTSTRAP_FAILED`.

- [ ] **Step 7: Run `Test-Local.ps1 -Layer Unit`, verify all green, and commit**

```powershell
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit
git add src/web/src/features/pairing/session-client.ts src/web/src/features/pairing/signalr-client.ts src/web/src/features/pairing/pairing-reducer.ts src/web/src/features/pairing/usePairingState.ts src/web/src/features/pairing/session-client.test.ts src/web/src/features/pairing/signalr-client.test.ts src/web/src/features/pairing/usePairingState.dom.test.tsx
git commit -m "fix(pairing): harden SignalR fallback, renewal, heartbeat, and session restore"
```

---

### Task 2: Soft-Probe `KeepaliveMonitor` (Owner/Guest Split) & WakeLock During Negotiation/Recovery (`M1.4` Keepalive, `M1.6` WakeLock)

**Files:**
- Modify: `src/web/src/features/transfer/keepalive.ts`
- Modify: `src/web/src/features/transfer/transfer-types.ts`
- Modify: `src/web/src/features/transfer/transfer-controller.ts`
- Modify: `src/web/src/features/transfer/batch-transfer-session.ts`
- Modify: `src/web/src/app/hooks/transfer-engine-wiring.ts`
- Modify: `src/web/src/app/hooks/useTransferEngine.ts`
- Modify: `src/web/src/app/hooks/useTransferSession.ts`
- Modify: `src/web/src/app/hooks/useWakeLock.ts`
- Modify: `src/web/src/app/App.tsx`
- Test: `src/web/src/features/transfer/transfer.test.ts`
- Test: `src/web/src/app/hooks/useTransferSession.dom.test.tsx`

**Interfaces:**
- Consumes: `KeepaliveMonitor` timeout.
- Produces:
  - `KeepaliveOptions.onTimeout?: () => void`, `TransferDependencies.onKeepaliveTimeout?: () => void`, `useWakeLock(active: boolean, transferringClass?: boolean): void`.
  - In `App.tsx`, bridge `useTransferSession`'s `onKeepaliveTimeout` to `peer.handleKeepaliveTimeout` via ref (`keepaliveTimeoutRef`, matching existing `beforePeerCloseRef` hook-ordering pattern).

- [ ] **Step 1: Write failing tests for `KeepaliveMonitor.onTimeout` and `useWakeLock` during negotiation/recovery**

- In `src/web/src/features/transfer/transfer.test.ts`, add:
  - `invokes onTimeout callback instead of closing channel when onTimeout is provided`
  - `still closes channel by default when onTimeout is omitted` (regression check)
- In `src/web/src/app/hooks/useTransferSession.dom.test.tsx`, add:
  - `acquires WakeLock when paired and connectionState is negotiating or recovering without adding body.transferring class, and releases when connected idle`
  - `passes onKeepaliveTimeout callback through createBatchTransferSession dependencies`

- [ ] **Step 2: Run Vitest on `transfer.test.ts` and `useTransferSession.dom.test.tsx` to verify RED**

- [ ] **Step 3: Implement `KeepaliveMonitor.onTimeout` wiring and `useWakeLock` extension**

- In `src/web/src/features/transfer/keepalive.ts`: add `onTimeout?: () => void` to `KeepaliveOptions`. On timeout (`now - this.lastInboundAt >= silenceTimeout`), call `this.stop(); if (this.options.onTimeout) this.options.onTimeout(); else this.options.channel.close();`.
- Propagate optional `onKeepaliveTimeout?: () => void` through `TransferDependencies` (`transfer-types.ts`), `Controller` (`transfer-controller.ts`), `SessionDependencies` (`batch-transfer-session.ts`), `TransferEngineCallbacks` (`transfer-engine-wiring.ts`), `UseTransferEngineOptions` (`useTransferEngine.ts`), `UseTransferSessionOptions` (`useTransferSession.ts`), and `App.tsx`.
- In `src/web/src/app/hooks/useWakeLock.ts`: `export function useWakeLock(active: boolean, transferringClass = active): void` so `document.body.classList.toggle('transferring', transferringClass)` remains tied to actual data transfer while `manager.acquire()` / `manager.release()` follows `active`.
- In `src/web/src/app/hooks/useTransferSession.ts:127`: compute `const keepScreenAwake = isTransferring || (pairIsPaired && (connectionState === 'negotiating' || connectionState === 'recovering'));` and call `useWakeLock(keepScreenAwake, isTransferring);`.

- [ ] **Step 4: Run `Test-Local.ps1 -Layer Unit` to verify GREEN and commit**

```powershell
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit
git add src/web/src/features/transfer/keepalive.ts src/web/src/features/transfer/transfer-types.ts src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/batch-transfer-session.ts src/web/src/app/hooks/transfer-engine-wiring.ts src/web/src/app/hooks/useTransferEngine.ts src/web/src/app/hooks/useTransferSession.ts src/web/src/app/hooks/useWakeLock.ts src/web/src/app/App.tsx src/web/src/features/transfer/transfer.test.ts src/web/src/app/hooks/useTransferSession.dom.test.tsx
git commit -m "feat(transfer): add keepalive soft-probe callback and expand WakeLock during recovery"
```

---

### Task 3: Bounded Multi-Restart, Network-Change Reaction, `begin()` Waiting, `channelOpen` Zombie Probe & Proactive TURN Refresh (`M1.4` Budget, `M1.5`, `M1.7`)

**Files:**
- Modify: `src/web/src/features/connection/connection-policy.ts`
- Modify: `src/web/src/features/connection/connection-types.ts`
- Modify: `src/web/src/features/connection/peer-connection.ts`
- Modify: `src/web/src/features/pairing/session-client.ts`
- Modify: `src/web/src/app/hooks/usePeerConnection.ts`
- Modify: `src/web/src/app/hooks/useTransferSession.ts`
- Modify: `src/web/src/app/App.tsx`
- Test: `src/web/src/features/connection/peer-connection.test.ts`
- Test: `src/web/src/features/pairing/session-client.test.ts`
- Create: `src/web/src/app/hooks/usePeerConnection.dom.test.tsx`

**Interfaces:**
- Consumes: `onKeepaliveTimeout` (Task 2), `SessionClient.getTurnCredentials()`.
- Produces:
  - `connection-policy.ts`: `MAX_ICE_RESTARTS_PER_PC = 3`, `RESTART_COOLDOWN_MS = 3000`, `NETWORK_CHANGE_GRACE = 1500`.
  - `SessionClient.getTurnCredentials(forceRefresh?: boolean)`: caches `{ credentials, expiresAtMs }` and proactively refreshes when `< 20%` of `ttlSeconds` remains.
  - `TransferController.probeLiveness?(timeoutMs?: number): Promise<boolean>`: sends `PING` and resolves `true` when inbound control/data arrives before `timeoutMs` (default `1500 ms`), else `false`.
  - `usePeerConnection`: accepts `probeChannel?: () => Promise<boolean>` (bridged via `probeChannelRef` in `App.tsx` so `usePeerConnection` can stay before `useTransferSession`); exposes `handleKeepaliveTimeout`, `turnConfigured`, and probes zombie `channelOpen === true` on `SessionChanged` reconnects.

- [ ] **Step 1: Write failing tests for bounded multi-restart, `begin()` `PEER_OFFLINE` wait, network change listeners, proactive TURN refresh & `channelOpen` zombie probe**

- In `src/web/src/features/connection/peer-connection.test.ts`, add:
  - `allows_up_to_MAX_ICE_RESTARTS_PER_PC_after_cooldown_and_resets_when_connected` (verifying 3 restarts succeed across sequential disconnects after cooldown, and 4th throws `RESTART_LIMIT`, while `disconnect_grace_5_seconds_then_one_restart` continues to pass unchanged!)
  - `begin_waits_for_SessionChanged_when_peer_offline_instead_of_immediate_failure`
  - `network_change_or_online_shortens_recovery_when_recovering`
- In `src/web/src/features/pairing/session-client.test.ts`, add:
  - `caches_turn_credentials_and_refreshes_when_remaining_ttl_below_20_percent`
- In `src/web/src/app/hooks/usePeerConnection.dom.test.tsx`, add:
  - `probes_active_channel_on_SessionChanged_reconnect_and_restarts_when_probe_fails`
  - `keeps_active_channel_on_SessionChanged_reconnect_when_probe_succeeds`
  - `handleKeepaliveTimeout_restarts_ice_for_owner_and_closes_and_observes_for_guest`

- [ ] **Step 2: Run Vitest on the new tests to verify RED**

- [ ] **Step 3: Implement bounded multi-restart, `begin()` `PEER_OFFLINE` wait, network listeners, TURN TTL caching & zombie channel probe**

- In `src/web/src/features/connection/connection-policy.ts`: export `MAX_ICE_RESTARTS_PER_PC = 3`, `RESTART_COOLDOWN_MS = 3000`, `NETWORK_CHANGE_GRACE = 1500`.
- In `src/web/src/features/connection/peer-connection.ts`:
  - Replace `restartUsed: boolean` with `restartCount = 0`, `lastRestartAt = 0`, `inFlightRestart = false`.
  - In `disconnected()`: skip if `this.state === 'failed' || this.grace !== undefined || this.inFlightRestart || this.restartCount >= MAX_ICE_RESTARTS_PER_PC`.
  - In `restartIce()`: enforce `this.restartCount >= MAX_ICE_RESTARTS_PER_PC`, set `this.inFlightRestart = true`, `this.restartCount++`, `this.lastRestartAt = this.clock.now()`. On `PEER_OFFLINE`/`PEER_UNAVAILABLE` when `this.opened`: restore `this.restartCount = Math.max(0, this.restartCount - 1); this.inFlightRestart = false;` and wait on `SessionChanged` before calling `restartIce()` again.
  - Reset `restartCount = 0`, `inFlightRestart = false`, `lastRestartAt = 0` in `opened()`, `nativeState()` (when `connected` + `channel.readyState === 'open'`), and `resetAssociation()`.
  - In `begin()`: catch `PEER_OFFLINE`/`PEER_UNAVAILABLE` when `this.owner` -> keep `'negotiating'` (within `INITIAL_ICE_TIMEOUT`) and listen on `SessionChanged` (`sessionId` & `'paired'`) to invoke `this.offer(false)`.
  - Bind `window.online` and `navigator.connection?.addEventListener('change', ...)` (cleaned up in `close()`): when `this.opened && this.owner && this.options.signaling.canSignal`, if `this.state === 'recovering' && !this.inFlightRestart && this.clock.now() - this.lastRestartAt >= RESTART_COOLDOWN_MS`, clear `grace` and call `restartIce()`; if `this.state === 'connected'`, invoke `this.options.onNetworkProbe?.()`.
- In `src/web/src/features/pairing/session-client.ts`: cache `cachedTurn: { data: ..., expiresAtMs: number, refreshThresholdMs: number } | null` so `getTurnCredentials(forceRefresh = false)` returns cached creds while `Date.now() < refreshThresholdMs` and fetches fresh creds once `< 20%` TTL remains (keeping explicit `getTurnCredentials()` unit/error semantics intact: network/404 returns `null` and clears cache).
- In `src/web/src/features/transfer/transfer-controller.ts` & `keepalive.ts`: add `probeLiveness(timeoutMs = 1500): Promise<boolean>` (sends `PING` and awaits next `recordInbound` callback within `timeoutMs`).
- In `src/web/src/app/hooks/usePeerConnection.ts` & `App.tsx`:
  - Add `pendingReconnect` ref when `isConnecting.current` is `true` on `SessionChanged`, triggering `startPeerConnection` after `finally` if still needed.
  - On `SessionChanged` (`isReconnect`) when `channelOpen && currentState !== 'failed' && currentState !== 'closed'`: call `probeChannel?.()` (`1500 ms`); if `false`, call `startPeerConnection(session, actorId)`.
  - Implement `handleKeepaliveTimeout`: Owner calls `controller.current?.restartIce()` (falling back to `activeChannel.current?.channel.close()` on error); Guest calls `activeChannel.current?.channel.close()` and `void signaling.observe(current.session.sessionId).catch(() => {})`.

- [ ] **Step 4: Run `Test-Local.ps1 -Layer Unit` to verify GREEN and commit**

```powershell
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit
git add src/web/src/features/connection/connection-policy.ts src/web/src/features/connection/connection-types.ts src/web/src/features/connection/peer-connection.ts src/web/src/features/pairing/session-client.ts src/web/src/features/transfer/keepalive.ts src/web/src/features/transfer/transfer-controller.ts src/web/src/features/transfer/transfer-types.ts src/web/src/app/hooks/usePeerConnection.ts src/web/src/app/hooks/useTransferSession.ts src/web/src/app/App.tsx src/web/src/features/connection/peer-connection.test.ts src/web/src/features/pairing/session-client.test.ts src/web/src/app/hooks/usePeerConnection.dom.test.tsx
git commit -m "feat(connection): support multi-restart, offline offer wait, network probe, and zombie check"
```

---

### Task 4: Direct-First & Deferred TURN Allocation, `LOCAL_HEAD_START_MS`, and Guest Fallback (`M2.1`, `M2.2` Client)

**Files:**
- Modify: `src/web/src/features/connection/connection-policy.ts`
- Modify: `src/web/src/features/connection/connection-types.ts`
- Modify: `src/web/src/features/connection/peer-connection.ts`
- Modify: `src/web/src/app/hooks/usePeerConnection.ts`
- Test: `src/web/src/features/connection/peer-connection.test.ts`
- Test: `src/web/src/app/hooks/usePeerConnection.dom.test.tsx`

**Interfaces:**
- Produces:
  - `connection-policy.ts`: `DIRECT_ICE_TIMEOUT = 7000`, `TURN_ICE_TIMEOUT = 12000`, `LOCAL_HEAD_START_MS = 250`, `hasTurnServer(servers: RTCIceServer[]): boolean`, `stripTurnServers(servers: RTCIceServer[]): RTCIceServer[]`.
  - `PeerConnectionController`: tracks `icePhase: 'direct' | 'turn-fallback'` separately from policy `options.allowTurn`.
  - `usePeerConnection`: initial `startPeerConnection` calls `api.connectionConfig(false)` (STUN-only); tracks `turnConfigured` boolean state when `refreshIceServers` actually discovers `turn:` URLs.

- [ ] **Step 1: Write failing tests for Direct-First, Deferred TURN, `LOCAL_HEAD_START_MS` + `end-of-candidates` ordering, 404 TURN fallback preservation, and Guest upgrade**

- In `src/web/src/features/connection/peer-connection.test.ts`:
  - `defers_turn_fetch_until_DIRECT_ICE_TIMEOUT_and_skips_when_direct_connects_early`
  - `escalates_to_turn_fallback_after_7s_when_direct_stalls_and_turn_servers_exist`
  - `preserves_full_20s_INITIAL_ICE_TIMEOUT_when_refreshIceServers_returns_no_turn_servers`
  - `delays_srflx_candidates_250ms_behind_host_and_flushes_srflx_before_null_end_of_candidates`
  - `guest_loads_turn_servers_before_createAnswer_when_allowTurn_true_and_attempt_escalates_or_relay_arrives`
  - `guest_still_rejects_RELAY_NOT_ALLOWED_when_allowTurn_false`
- In `src/web/src/app/hooks/usePeerConnection.dom.test.tsx`:
  - `calls_connectionConfig_false_initially_and_never_fetches_turn_credentials_when_direct_succeeds`

- [ ] **Step 2: Run Vitest on `peer-connection.test.ts` and `usePeerConnection.dom.test.tsx` to verify RED**

- [ ] **Step 3: Implement `DIRECT_ICE_TIMEOUT`, `LOCAL_HEAD_START_MS` buffering, and Guest TURN upgrade**

- In `src/web/src/features/connection/connection-policy.ts`: add constants `DIRECT_ICE_TIMEOUT = 7000`, `TURN_ICE_TIMEOUT = 12000`, `LOCAL_HEAD_START_MS = 250`, and helpers `hasTurnServer(servers)` / `stripTurnServers(servers)`.
- In `src/web/src/features/connection/peer-connection.ts`:
  - Initialize `this.icePhase = hasTurnServer(this.configuration.iceServers) ? 'turn-fallback' : 'direct'`.
  - Candidate buffering in `pc.onicecandidate`:
    - Send `host` and non-`srflx` candidates immediately.
    - When `candidate` contains `typ srflx` and `!this.opened` and `!this.endSent`: push to `this.srflxBuffer` and start `this.srflxTimer` (`LOCAL_HEAD_START_MS = 250 ms`) to flush all buffered `srflx` envelopes in order.
    - When `event.candidate === null`: flush `this.srflxBuffer` immediately BEFORE calling `relayIce` for `candidate: null`, and set `this.endSent = true`.
    - Cancel `srflxTimer` and clear `srflxBuffer` in `opened()`, `resetAssociation()`, `close()`, and new `offer()` / `remoteAttempt()`.
  - Direct-First escalation (Owner):
    - In `begin()` (and `offer(false)` completion): if `this.options.allowTurn && this.icePhase === 'direct' && this.options.refreshIceServers && this.turnAvailable !== false`, schedule `this.directDeadline` (`DIRECT_ICE_TIMEOUT = 7000 ms`).
    - When `directDeadline` fires (or `nativeState()` sees `iceConnectionState === 'failed'` when `!this.opened && this.icePhase === 'direct'`), invoke `escalateToTurnFallback()`:
      - Fetch `refreshed = await this.options.refreshIceServers()`.
      - If `!hasTurnServer(refreshed)`: set `this.turnAvailable = false` and let the already-running `INITIAL_ICE_TIMEOUT` (20s) finish undisturbed!
      - If `hasTurnServer(refreshed)`: set `this.turnAvailable = true`, `this.icePhase = 'turn-fallback'`, `this.configuration = { ...this.configuration, iceServers: directIceServers(refreshed, true) }`, apply `pc.setConfiguration?.(this.configuration)` (if `InvalidModificationError`, recreate PC on next attempt cleanly), ensure `setDeadline(TURN_ICE_TIMEOUT)`, and call `await this.offer(true)`.
  - Guest upgrade: in `remoteAttempt`, `acceptSdp`, `acceptIce`:
    - Keep `if (!this.options.allowTurn && containsRelay(...)) throw new ApiError('RELAY_NOT_ALLOWED', 0)`.
    - If `this.options.allowTurn && this.icePhase === 'direct' && this.options.refreshIceServers` and (`attempt.generation >= 2` or `containsRelay(...)`), invoke coalesced `ensureTurnServersLoaded()` so `pc.setConfiguration(...)` includes TURN servers BEFORE `pc.createAnswer()`!
- In `src/web/src/app/hooks/usePeerConnection.ts`:
  - Call `api.connectionConfig(false)` in `startPeerConnection` (instead of `api.connectionConfig(true)`).
  - Track `const [turnConfigured, setTurnConfigured] = useState(false)` when `refreshIceServers` returns any server with `turns?:`.

- [ ] **Step 4: Run `Test-Local.ps1 -Layer Unit` to verify GREEN and commit**

```powershell
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit
git add src/web/src/features/connection/connection-policy.ts src/web/src/features/connection/connection-types.ts src/web/src/features/connection/peer-connection.ts src/web/src/app/hooks/usePeerConnection.ts src/web/src/features/connection/peer-connection.test.ts src/web/src/app/hooks/usePeerConnection.dom.test.tsx
git commit -m "feat(connection): implement direct-first ICE, local head start, and deferred TURN fallback"
```

---

### Task 5: Accurate Route Inspection, Safe `TURN -> P2P/LAN` Route Upgrade & `scopeViolation` Diagnostics (`M2.3`, `M2.5`)

**Files:**
- Modify: `src/web/src/features/connection/route-inspection.ts`
- Modify: `src/web/src/features/connection/diagnostics.ts`
- Modify: `src/web/src/features/connection/DiagnosticsPanel.tsx`
- Modify: `src/web/src/features/connection/peer-connection.ts`
- Modify: `src/web/src/app/hooks/usePeerConnection.ts`
- Modify: `src/web/src/app/App.tsx`
- Test: `src/web/src/features/connection/route-inspection.test.ts`
- Test: `src/web/src/features/connection/diagnostics.test.ts`
- Test: `src/web/src/features/connection/peer-connection.test.ts`

**Interfaces:**
- Produces:
  - `inspectConnectionRoute(pc)`: relies on `selectedPair` (`selectedCandidatePairId` / `selected` / `nominated`) rather than non-selected `hasSucceededLanPair(stats)`.
  - `PeerConnectionController.probeDirectRouteUpgrade?(): Promise<void>`: Owner probes direct-only (`stripTurnServers`) ICE restart without closing active channel; restores TURN servers if direct probe fails to switch off `relay`.
  - `readConnectionDiagnostics(pc, allowTurn = false)`: keeps default `allowTurn = false` and exact 17-key `redactDiagnostics` shape; `scopeViolation = !allowTurn && (local === 'relay' || remote === 'relay')`.

- [ ] **Step 1: Write failing tests for accurate route inspection, `scopeViolation` with `allowTurn`, and safe route upgrade**

- Update `src/web/src/features/connection/route-inspection.test.ts:282-316` (intentionally replacing old `hasSucceededLanPair` override test with `inspectConnectionRoute_reports_P2P_when_selected_pair_is_srflx_even_if_another_lan_pair_succeeded` — documenting why `selectedCandidatePairId` must govern actual route).
- Add to `src/web/src/features/connection/diagnostics.test.ts`:
  - `relay_candidate_is_not_scope_violation_when_allowTurn_is_true`
  - `DiagnosticsPanel suppresses red scopeViolation alert when allowTurn is true`
- Add to `src/web/src/features/connection/peer-connection.test.ts`:
  - `probeDirectRouteUpgrade_reconfigures_direct_servers_and_keeps_channel_open_if_upgrade_fails`

- [ ] **Step 2: Run Vitest on `route-inspection.test.ts`, `diagnostics.test.ts`, `peer-connection.test.ts` to verify RED**

- [ ] **Step 3: Implement route inspection fix, `probeDirectRouteUpgrade`, and `DiagnosticsPanel` `allowTurn` wiring**

- In `src/web/src/features/connection/route-inspection.ts`: remove `hasSucceededLanPair(stats)` fallback at line 192 (keeping `isLanCandidatePair`, `sharesRouterAddress`, and low-RTT heuristic on `selectedPair`).
- In `src/web/src/features/connection/diagnostics.ts` & `DiagnosticsPanel.tsx` & `App.tsx`:
  - Update `readConnectionDiagnostics(pc: RTCPeerConnection, allowTurn = false)` so `scopeViolation = !allowTurn && (result.localCandidateType === 'relay' || result.remoteCandidateType === 'relay')`.
  - Add `allowTurn?: boolean` prop to `DiagnosticsPanel` and pass `allowTurn={peer.turnConfigured}` from `App.tsx`.
- In `src/web/src/features/connection/peer-connection.ts` & `usePeerConnection.ts` & `App.tsx`:
  - Add `probeDirectRouteUpgrade()` on `PeerConnectionController` (Owner only, when `opened && state === 'connected' && signaling.canSignal`): temporarily strips `turn:` servers from `pc.setConfiguration`, runs `offer(true)` (`iceRestart: true`), and if `inspectConnectionRoute` or timer (`DIRECT_ICE_TIMEOUT`) stays failed/still `TURN`, restores full TURN servers without dropping an open `channel`!
  - In `usePeerConnection.ts`: accept `isTransferring?: () => boolean` (bridged via `isTransferringRef` in `App.tsx`) — only trigger `probeDirectRouteUpgrade()` when `connection.state === 'connected' && routeType === 'TURN' && !isTransferring?.()`, bounded to at most 2 probes per association with `60_000 ms` cooldown (reset cooldown on `window.online` / `navigator.connection` `change`).

- [ ] **Step 4: Run `Test-Local.ps1 -Layer Unit` to verify GREEN and commit**

```powershell
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer Unit
git add src/web/src/features/connection/route-inspection.ts src/web/src/features/connection/diagnostics.ts src/web/src/features/connection/DiagnosticsPanel.tsx src/web/src/features/connection/peer-connection.ts src/web/src/app/hooks/usePeerConnection.ts src/web/src/app/App.tsx src/web/src/features/connection/route-inspection.test.ts src/web/src/features/connection/diagnostics.test.ts src/web/src/features/connection/peer-connection.test.ts
git commit -m "fix(connection): fix route telemetry, add safe TURN->direct upgrade, and scope diagnostics alert"
```

---

### Task 6: Backend `TurnOptions` Port/TLS Support, Safe Auto-STUN Derivation & Full Verification Gate (`M2.2` Server, `M2.4`)

**Files:**
- Modify: `src/server/Features/Turn/TurnOptions.cs`
- Modify: `src/server/Features/Turn/TurnCredentialsEndpoint.cs`
- Modify: `src/server/Extensions/WebApplicationExtensions.cs`
- Test: `tests/PeerDrop.Server.Tests/TurnOptionsTests.cs`
- Test: `tests/PeerDrop.Server.Tests/TurnCredentialsTests.cs`
- Test: `tests/PeerDrop.Server.Tests/ConnectionConfigurationTests.cs`

**Interfaces:**
- Produces on `TurnOptions`: `Port` (default `3478`), `TlsPort` (`int?`), `EnableUdp` (default `true`), `EnableTcp` (default `true`), `EnableTls` (default `false`).
- Produces on `GET /api/turn-credentials`: `urls` dynamically built from enabled transports (`turn:{server}:{Port}?transport=udp`, `turn:{server}:{Port}?transport=tcp`, `turns:{server}:{TlsPort}?transport=tcp`).
- Produces on `GET /api/connection-config`: auto-appends `stun:{turn.Server}:{turn.Port}` ONLY when `PeerDrop:StunUrls` is empty AND `Turn.Secret` is non-empty AND `Turn.Server` is non-empty/non-localhost/non-loopback AND (`Turn.EnableUdp || Turn.EnableTcp`).

- [ ] **Step 1: Write failing backend xUnit tests in `TurnOptionsTests.cs`, `TurnCredentialsTests.cs`, and `ConnectionConfigurationTests.cs`**

- `TurnOptionsTests.cs`:
  - `Production_rejects_turn_with_no_enabled_transports`
  - `Production_rejects_enable_tls_without_tls_port`
  - `Turn_credentials_supports_custom_port_and_turns_tls_url`
- `ConnectionConfigurationTests.cs`:
  - `Connection_config_derives_stun_from_turn_server_only_when_stun_urls_empty_and_turn_configured`
  - `Connection_config_does_not_override_explicit_stun_urls_when_turn_configured`
  - `Connection_config_does_not_derive_stun_from_default_localhost_turn_without_secret`

- [ ] **Step 2: Run `dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj` to verify RED**

- [ ] **Step 3: Implement `TurnOptions`, `TurnOptionsValidator`, `TurnCredentialsEndpoint`, and `WebApplicationExtensions`**

- Update `src/server/Features/Turn/TurnOptions.cs`, `TurnCredentialsEndpoint.cs`, and `src/server/Extensions/WebApplicationExtensions.cs` per the Interfaces above.

- [ ] **Step 4: Run backend tests + full Docker gate (`Test-Local.ps1 -Layer All`) and commit**

```powershell
pwsh -NoProfile -File scripts/dotnet.ps1 test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj
pwsh -NoProfile -File scripts/Test-Local.ps1 -Layer All
git add src/server/Features/Turn/TurnOptions.cs src/server/Features/Turn/TurnCredentialsEndpoint.cs src/server/Extensions/WebApplicationExtensions.cs tests/PeerDrop.Server.Tests/TurnOptionsTests.cs tests/PeerDrop.Server.Tests/TurnCredentialsTests.cs tests/PeerDrop.Server.Tests/ConnectionConfigurationTests.cs
git commit -m "feat(turn): support configurable TURN port/TLS and safe auto-STUN derivation"
```
