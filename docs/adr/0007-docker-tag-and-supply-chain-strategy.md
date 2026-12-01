# ADR 0007: Separate Edge vs. Release Docker Tags with Provenance and Signing

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

Publishing `:latest` automatically on every push to `main` mixes unreleased development commits with stable releases and bypasses explicit deployment review. Public container distribution also requires vulnerability scanning, dependency transparency, and cryptographic verification.

## Decision

- Split [`.github/workflows/cd.yml`](../../.github/workflows/cd.yml) publishing semantics:
  - `main` pushes publish `:edge` and `:sha-<short>` only.
  - Annotated `v*` tags (`verify-release-ref` gate) publish semantic version tags (`:X.Y.Z`, `:X.Y`) and `:latest`.
- Gate image pushes behind the GitHub `production` deployment environment for manual approval.
- Run **Trivy** vulnerability scanning before push, attach **SPDX SBOM** (`sbom: true`) and **SLSA provenance** (`provenance: mode=max`) via Buildx, and sign pushed manifests with **keyless Cosign** (`id-token: write`).
- Pin every GitHub Action in CI/CD workflows by full 40-character commit SHA.

## Consequences

- Breaking tag behavior change: downstream consumers pulling `:latest` only receive approved tagged releases; automated tracking of `main` uses `:edge`.
- Consumers can verify image provenance and signatures directly against Sigstore/Cosign before deploying.
