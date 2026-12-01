# ADR 0004: Chiseled Container Runtime with CLI `--healthcheck` Probe

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

The previous production image used the standard Debian-based ASP.NET runtime image and had no container `HEALTHCHECK`. For public-internet deployment, we want minimal attack surface (no shell, package manager, or HTTP client tools like `curl`), non-root execution, read-only root filesystem, dropped Linux capabilities, and pinned base digests.

## Decision

- Use digest-pinned **`mcr.microsoft.com/dotnet/aspnet:10.0.15-noble-chiseled`** as the production runtime stage in `Dockerfile`, with digest-pinned `node:26.13.1-bookworm-slim` and `mcr.microsoft.com/dotnet/sdk:10.0-noble` build stages.
- Implement a built-in `--healthcheck` command in `PeerDrop.Server` (`ContainerHealthCheck`) that inspects `ASPNETCORE_URLS` / `URLS`, normalizes wildcard bind hosts (`+`, `*`, `0.0.0.0`, `[::]`) to loopback `127.0.0.1`, probes `/health/live`, and exits `0` or `1` without booting Kestrel or requiring `curl`/`sh`.
- When running direct HTTPS (`compose.https.yaml`), pin loopback TLS verification to the configured `Kestrel__Certificates__Default__Path` certificate thumbprint rather than disabling certificate validation.
- Harden `compose.yaml` with `read_only: true`, `/tmp` `tmpfs`, `cap_drop: [ALL]`, `no-new-privileges:true`, resource limits, and a named volume for `/home/app/.aspnet/DataProtection-Keys` pre-owned by `$APP_UID` (`1654`).

## Consequences

- Attack surface and image size shrink substantially because no shell or OS utilities exist inside the production container.
- Interactive debugging inside the running container uses `docker logs` and OpenTelemetry/Prometheus telemetry rather than `docker exec sh`.
