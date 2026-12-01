# ADR 0007: Separate Edge vs. Release Docker Tags with Provenance and Signing

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

Publishing `:latest` automatically on every push to `main` mixes unreleased development commits with stable releases and bypasses explicit deployment review. Public container distribution also requires vulnerability scanning, dependency transparency, and cryptographic verification.

## Considered Options

1. **Split `main` (`:edge`, `:sha-<short>`) from verified `v*` tag releases (`:latest`, `:X.Y.Z`, `:X.Y`), gated behind Trivy multi-arch scans, `production` approval, SBOM/SLSA provenance, and keyless Cosign signing.**
2. **Continue auto-publishing `:latest` on every commit to `main` without attestation.**

## Decision Outcome

Chosen option: **Option 1** — split [`.github/workflows/cd.yml`](../../.github/workflows/cd.yml) publishing semantics so `main` pushes publish `:edge` and `:sha-<short>` only, while annotated `v*` tags (`verify-release-ref`) publish semantic version tags and `:latest`, gated by the GitHub `production` environment, multi-arch per-platform **Trivy** scans on staging digests, **SPDX SBOM** + **SLSA provenance** (`mode=max`), **keyless Cosign** signing, and SHA-pinned GitHub Actions.

### Consequences

- **Pros:** Consumers pulling `:latest` only receive approved tagged releases and can verify SBOM, provenance, and Cosign signatures against Sigstore before deploying; automated tracking of `main` still works via `:edge`.
- **Cons:** Releasing `:latest` requires tagging and manual `production` environment approval; multi-arch promotion requires a staging tag (`:sha-<full-sha>-staging`) that is retained on Docker Hub and must be pruned manually.
