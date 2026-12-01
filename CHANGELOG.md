# Changelog

All notable changes to PeerDrop will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Public GitHub repository structure: `LICENSE` (MIT), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, Issue/PR templates, Dependabot, and GitHub Actions CI.
- Built-in i18n system (`en` default, `vi` supported) with runtime language toggle and key-parity tests.
- ESLint 9, Prettier, `.editorconfig`, and shared `Directory.Build.props` analyzer enforcement.
- Modular backend services (`ConnectionTracker`, `NegotiationCoordinator`, `PermitIssuer`, `SlidingWindowBudget`, `Extensions/`) and frontend app hooks (`useTheme`, `usePeerConnection`, `useTransferSession`).

### Changed
- **Breaking (Docker tags):** Container builds from `main` now publish `:edge` and `:sha-<short>` instead of `:latest`; `:latest`, `:<version>`, and `:<major>.<minor>` are now published exclusively from verified `v*` release tags with SBOM, SLSA provenance (`mode=max`), and keyless Cosign signatures.
- Standardized package management on `npm` workspaces (removed duplicate `pnpm-lock.yaml` lockfiles).
- Replaced `.superpowers/` runner cache references in `scripts/` with `.cache/`.
- Consolidated CSS styles and removed inline JSX styles across connection, preview, and device banner components.

### Removed
- Orphaned and unwired experimental modules (`TransferFeed.tsx`, `DirectDiskStorage`, `MemoryBlobStorage`, `BatchKvStore`, `worker-placeholder.ts`).
- Internal planning/competitor docs (`docs/competitor_analysis_vgo.md`, `docs/superpowers/`, `docs/validation/`).
