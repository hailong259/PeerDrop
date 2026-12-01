# Changelog

All notable changes to PeerDrop will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Public GitHub repository structure: `LICENSE` (MIT), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, Issue/PR templates, Dependabot, and GitHub Actions CI.
- Built-in i18n system (`en` default, `vi` lazy-loaded) with runtime language toggle, `Intl.PluralRules` pluralization, external FOUC-free `/theme-boot.js`, and key-parity tests.
- Oxlint type-aware linting (`oxlint-tsgolint` + `jsx-a11y` + `--deny-warnings`), Prettier, strict TypeScript flags (`isolatedModules`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`), `.editorconfig`, and shared `Directory.Build.props` analyzer/audit enforcement (`<Version>0.1.0</Version>`).
- Production security hardening: per-IP/actor rate limits, `ValidateOnStart` `PeerDrop:Limits` and `TurnOptions` validation, strict CSP & HTTPS-conditional HSTS headers, `ProblemDetails` exception mapping with full server-side exception logging, `/health/live` + `/health/ready` checks with `/health/diag` restricted to Development/Testing, and isolated text/PDF media previews.
- OpenTelemetry instrumentation (`Meter("PeerDrop")`, optional OTLP export, Production JSON console logs) and strongly-typed SignalR contract tests (`PeerHubContractTests`).
- Supply-chain and container hardening: digest-pinned chiseled runtime image (`aspnet:10.0.15-noble-chiseled`) with built-in `--healthcheck`, `read_only: true` Compose profile, SHA-pinned CI actions, CodeQL, Trivy, Dependency Review, markdown link checking, and bundle budget gate (`<= 350 KB` entry chunk).
- Modular backend services (`ConnectionTracker`, `NegotiationCoordinator`, `PermitIssuer`, `SlidingWindowBudget`, `Extensions/`) and decomposed frontend modules (`usePairingState`, `InviteQr`, `JoinByCode`, `keepalive`, `sender-pipeline`, `receiver-pipeline`, `resume-negotiation`).
- Architecture Decision Records under `docs/adr/`, English architecture/HTTPS runbooks, and release guide (`docs/development/releasing.md`).

### Changed
- **Breaking (Docker tags):** Container builds from `main` now publish `:edge` and `:sha-<short>` instead of `:latest`; `:latest`, `:<version>`, and `:<major>.<minor>` are now published exclusively from verified `v*` release tags with SBOM, SLSA provenance (`mode=max`), and keyless Cosign signatures after `production` environment approval.
- Invalid or missing `X-CSRF-TOKEN` headers on state-changing HTTP routes return HTTP `403` with error code `CSRF_REJECTED` (diverging from the initial `400 CSRF_INVALID` draft to align with origin/CSRF authorization semantics).
- Standardized package management on `npm` workspaces and added root convenience scripts (`start:local`, `test:gate`, `test:compose`, `check`) with cross-platform PowerShell support.
- Separated optional TURN relay configuration into `compose.turn.yaml` so default `docker compose up` remains zero-config.
- Hardened mobile/background DataChannel keepalive and SignalR lifecycle timers against OS tab suspension.
- .NET SDK pin moved from `10.0.115` to `10.0.404` in `global.json`, `scripts/sdk-pin.json`, and the Dockerfile build stage, so tests and the production image build on the same SDK. MCR does not publish a `10.0.115-noble` image. `scripts/check-sdk-pin.mjs` now requires an exact match and `--verify-image` runs in every `checks.yml` server job.
- `DOCKERHUB_USERNAME` must be a repository variable (it was documented as a `production` environment variable); the scheduled edge scan cannot read environment-scoped variables.

### Removed
- Misleading `Open save folder` (`openFolderBtn` / `onOpenFolder`) button that invoked `showOpenFilePicker` and discarded the selection; the saved folder name remains displayed on completion.
- Orphaned and unwired experimental modules (`TransferFeed.tsx`, `DirectDiskStorage`, `MemoryBlobStorage`, `BatchKvStore`, `batch-kv` endpoints, `worker-placeholder.ts`, `ManualTimeProvider`) and unused dependencies (`canvas-confetti`).
- Legacy `PeerDrop.sln` (standardized on `PeerDrop.slnx`), superseded `implementation-decisions.md` (migrated to `docs/adr/`), and internal planning docs.

### Security
- Security headers (CSP, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP, HSTS) are applied through `Response.OnStarting`, so 4xx/5xx `ProblemDetails` responses written after `Response.Clear()` keep them.
- coturn overlay hardened against SSRF: `--no-cli`, `--no-multicast-peers`, `--no-tcp-relay`, required `--external-ip`, and `--denied-peer-ip` for private, loopback, link-local, CGNAT, benchmarking (`198.18.0.0/15`), IETF (`192.0.0.0/24`), reserved (`240.0.0.0/4`), ULA, IPv4-mapped (`::ffff:0:0/96`), and NAT64 (`64:ff9b::/96`) ranges.
- coturn runs read-only with `cap_drop: [ALL]` (+`NET_BIND_SERVICE`), `no-new-privileges`, tmpfs scratch mounts, and relay quotas (`PEERDROP_TURN_USER_QUOTA`, `PEERDROP_TURN_TOTAL_QUOTA`, `PEERDROP_TURN_MAX_BPS`).
- Join requests key the per-IP budget on the same IPv6 `/64` partition as the HTTP rate limiter, and the global join budget is still charged before code lookup (ADR 0008).
- The global join-budget warning is logged at most once per rate window; every rejection is still counted in `peerdrop.ratelimit.rejected{policy="pairing-global"}`.
- CD pushes one multi-arch staging digest, scans it with Trivy for `linux/amd64` and `linux/arm64`, promotes tags only after both scans pass, fails if a promoted tag resolves to a different digest, and signs the scanned digest with Cosign. Staging tags (`:sha-<full-sha>-staging`) are retained.

### Fixed
- Locale bootstrap mounts in English when the saved locale chunk fails or stalls instead of leaving a blank page.
- Lazy sections (workspace, diagnostics, media preview) recover from chunk-load failures through their error boundaries; the media preview has its own boundary so a preview crash no longer unmounts the transfer engine.
- DataChannel keepalive treats a hidden-tab tick gap longer than the hidden timeout as an OS suspend and pings instead of closing a live channel (Safari/iOS run the late tick before `visibilitychange`).
- `onStartNew` keeps `lastSaved`, matching the pre-refactor behavior.
- Container healthcheck resolves its URL with ASP.NET's precedence (`URLS`, `ASPNETCORE_URLS`, `ASPNETCORE_HTTP_PORTS`, `ASPNETCORE_HTTPS_PORTS`).
- The scheduled edge scan skips with a notice when `:edge` is not published yet instead of failing.
