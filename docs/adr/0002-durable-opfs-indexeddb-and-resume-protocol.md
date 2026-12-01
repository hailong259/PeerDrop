# ADR 0002: Durable OPFS + IndexedDB Storage and Receiver-Initiated Resume Protocol

- **Status:** Accepted
- **Date:** 2026-11-18 (updated 2026-12-01)

## Context

Large peer-to-peer transfers fail if browser tabs reload, lose network connectivity temporarily, or hit crashes during block commits. Browser RAM cannot hold multi-gigabyte files cleanly, and resuming with a swapped file on either side would corrupt the output.

## Considered Options

1. **OPFS (`FileSystemSyncAccessHandle`) 1 MiB integrity blocks + IndexedDB checkpoint journal + receiver-initiated resume protocol.**
2. **In-memory `ArrayBuffer`/`Blob` buffering with restart-from-zero on disconnect.**
3. **Changing the fast source fingerprint format to read the entire file on every resume check.**

## Decision Outcome

Chosen option: **Option 1** — persist partial transfers inside a dedicated Web Worker using **OPFS (`FileSystemSyncAccessHandle`)** for 1 MiB verified integrity blocks (`Write` -> `flush()`) paired with an **IndexedDB** checkpoint journal (`transferId`, immutable manifest, `durableOffset`, per-block hashes).

- Guard single-writer access per `transferId` via **Web Locks** and expose optional `StoragePort.interrupt()` to recreate a wedged storage worker without blocking cancellation.
- Use receiver-initiated `RESUME_OFFER` -> sender full-source validation -> `RESUME_ACCEPT` (authorized with fresh single-use permits on the new pairing session).
- Keep the fast source fingerprint format unchanged (header/size/mtime) rather than breaking backward compatibility with persisted resume records; any mid-file source discrepancy is still caught during `FILE_END` full-file SHA-256 verification.

### Consequences

- **Pros:** Crash windows between OPFS write, flush, and IndexedDB commit roll back cleanly to the last contiguous verified block boundary; preserving the fast fingerprint format avoids invalidating in-flight resume journals across patch upgrades.
- **Cons:** Resuming requires the sender to reselect and verify the source file (`O(N)` read/hash) when its in-memory `SessionFileCache` entry is no longer present, and depends on browser OPFS/IndexedDB worker APIs.
