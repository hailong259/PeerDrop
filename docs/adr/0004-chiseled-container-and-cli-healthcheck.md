# ADR 0004: Chiseled Container Runtime with CLI `--healthcheck` Probe

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

The previous production image used the standard Debian-based ASP.NET runtime image and had no container `HEALTHCHECK`. For public-internet deployment, we want minimal attack surface (no shell, package manager, or HTTP client tools like `curl`), non-root execution, read-only root filesystem, dropped Linux capabilities, and pinned base digests.

## Considered Options

1. **Digest-pinned `aspnet:10.0.15-noble-chiseled` runtime with built-in CLI `--healthcheck` probe and hardened Compose profile.**
2. **Distroless or Debian-slim image shipping `curl` / shell utilities solely for container healthchecks.**
3. **Unmanaged host execution without container hardening.**

## Decision Outcome

Chosen option: **Option 1** — use digest-pinned **`mcr.microsoft.com/dotnet/aspnet:10.0.15-noble-chiseled`** as the production runtime stage in [`Dockerfile`](../../Dockerfile) alongside digest-pinned Node and `.NET SDK` build stages, and implement a built-in `--healthcheck` command in `PeerDrop.Server` (`ContainerHealthCheck`) that resolves `URLS` / `ASPNETCORE_URLS` / `ASPNETCORE_HTTP_PORTS` / `ASPNETCORE_HTTPS_PORTS`, normalizes wildcard bind hosts to loopback, probes `/health/live`, and exits `0` or `1` without booting Kestrel.

- When running direct HTTPS (`compose.https.yaml`), pin loopback TLS verification to the configured `Kestrel__Certificates__Default__Path` certificate thumbprint rather than disabling certificate validation.
- Harden `compose.yaml` with `read_only: true`, `/tmp` `tmpfs`, `cap_drop: [ALL]`, `no-new-privileges:true`, resource limits, and a named volume for `/home/app/.aspnet/DataProtection-Keys` pre-owned by `$APP_UID` (`1654`).

### Consequences

- **Pros:** Attack surface and image size shrink substantially because no shell, package manager, or HTTP client binary exists inside the production container; container healthchecks verify TLS thumbprints accurately without shell scripts.
- **Cons:** Interactive debugging inside the running container uses `docker logs` and OpenTelemetry/Prometheus telemetry rather than `docker exec sh`, and custom HTTP client binaries must be replicated in managed code if future probes are needed.
