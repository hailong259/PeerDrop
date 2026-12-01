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

### Removed
- Misleading `Open save folder` (`openFolderBtn` / `onOpenFolder`) button that invoked `showOpenFilePicker` and discarded the selection; the saved folder name remains displayed on completion.
- Orphaned and unwired experimental modules (`TransferFeed.tsx`, `DirectDiskStorage`, `MemoryBlobStorage`, `BatchKvStore`, `batch-kv` endpoints, `worker-placeholder.ts`, `ManualTimeProvider`) and unused dependencies (`canvas-confetti`).
- Legacy `PeerDrop.sln` (standardized on `PeerDrop.slnx`), superseded `implementation-decisions.md` (migrated to `docs/adr/`), and internal planning docs.
