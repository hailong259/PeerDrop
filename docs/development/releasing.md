# Releasing PeerDrop

PeerDrop follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) and tracks the application version in two places:

- Server assembly version: [`Directory.Build.props`](../../Directory.Build.props) (`<Version>X.Y.Z</Version>`)
- Web package version: [`src/web/package.json`](../../src/web/package.json) (`"version": "X.Y.Z"`)

## Tag and Publishing Strategy

Container builds are published by [`.github/workflows/cd.yml`](../../.github/workflows/cd.yml):

- **Pushes to `main`**: Run the full verification pipeline, scan the image with Trivy, generate an SBOM and SLSA provenance (`mode=max`), sign with keyless Cosign, and publish `:edge` and `:sha-<short>` tags after manual approval in the `production` GitHub environment.
- **Annotated release tags (`vX.Y.Z`)**: Verify that the tag matches `v*`, pass all verification and Trivy gates, require manual approval in the `production` environment, and publish `:X.Y.Z`, `:X.Y`, and `:latest` alongside SBOM, SLSA provenance, and Cosign signatures.

### Repository configuration

- `DOCKERHUB_USERNAME`: **repository variable** (Settings → Secrets and variables → Actions → Variables). It is not secret, and a repository-level variable is required so the scheduled [`trivy-edge-scan.yml`](../../.github/workflows/trivy-edge-scan.yml) job, which does not use the `production` environment, can resolve the image name. Otherwise the scan is silently skipped.
- `DOCKERHUB_TOKEN`: secret in the `production` environment. The environment must allow branch `main` and tag pattern `v*`.

### Promotion and signing

`cd.yml` builds the multi-arch image once and pushes it to `:sha-<full-sha>-staging`. Trivy scans that pushed digest for `linux/amd64` and `linux/arm64`. Only after both scans pass does `docker buildx imagetools create` point the target tags at the same digest; the workflow fails if a promoted tag resolves to a different digest, then signs the scanned digest with Cosign.

The `:sha-<full-sha>-staging` tags are **kept** on Docker Hub, including for runs whose scan failed. They are not cleaned up automatically; prune them manually in Docker Hub if they accumulate, and do not deploy them.

## Release Checklist

1. Create a release preparation branch from `main`.
2. Update `<Version>` in `Directory.Build.props` and `"version"` in `src/web/package.json` to `X.Y.Z`.
3. Move entries in [`CHANGELOG.md`](../../CHANGELOG.md) from `[Unreleased]` to a dated `[X.Y.Z] - YYYY-MM-DD` section.
4. Run the full verification suite locally:
   ```sh
   npm run check
   ```
5. Open a PR, wait for [CI](../../.github/workflows/ci.yml) (`web`, `server`, `browser`, `compose`, `docs`, `dependency-review`) and [CodeQL](../../.github/workflows/codeql.yml) to pass, and merge to `main`.
6. Create and push an annotated tag from the verified `main` commit:
   ```sh
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```
7. Approve the `production` deployment gate in GitHub Actions when prompted by `cd.yml`.
8. Draft a GitHub Release for `vX.Y.Z` summarizing the `CHANGELOG.md` entry and attach verification notes.
