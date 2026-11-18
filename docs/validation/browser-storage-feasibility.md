# Automated browser storage feasibility

Date: 2026-11-16 (Asia/Saigon). Scope: throwaway probe, not product implementation.

## Result

**PASS: 36/36 automated checks, 0 failed, 0 skipped, 0 retries.**

Runner: Linux disposable Docker container `mcr.microsoft.com/playwright:v1.65.0-noble`; Playwright 1.65.0. Trusted `https://localhost:46100`; test CA installed only inside the owned container (CA/NSS), no browser TLS bypass or host certificate-store changes.

| Profile | Engine build | Checks | Largest functional fixture | Result |
| --- | --- | --- | --- | --- |
| chromium | 158.0.8127.18 | 9 | 100 MiB | PASS |
| chromium-mobile | 158.0.8127.18 | 9 | 100 MiB | PASS |
| webkit | 27.2 | 9 | 100 MiB | PASS |
| webkit-mobile | 27.2 | 9 | 100 MiB | PASS |

## Assertions exercised

- Zero-byte, 8 MiB, 64 MiB, 100 MiB sources generated on disk; independent Node SHA-256 used as expected digest.
- Partial write, flush and IndexedDB checkpoint; browser process close/relaunch with the same owned persistent profile and HTTPS origin; resume writes only the missing suffix.
- OPFS export sandbox copy, full hash verification; actual browser download artifact verified independently at 8 MiB in each profile.
- Crash after flush but before journal commit rolls back the uncommitted suffix.
- Corruption in a committed prefix rolls back to the first invalid block before resume.
- Wrong source and injected quota/capability failures retain the prior safe checkpoint.
- Injected native export cancellation retains the verified partial file.
- Read-buffer instrumentation observed at most 1 MiB per read; this is not a measurement of browser/OS RAM.

## Runtime finding and resolution

WebKit 27.2/Linux exposes OPFS in ephemeral contexts but getDirectory failed with UnknownError. A separate diagnostic compared ephemeral and persistent contexts on both engines: persistent WebKit successfully opened OPFS sync handles. Tests use owned persistent profiles to measure ordinary browsing and reopening; profiles are isolated per test and removed with the disposable container. No storage API was mocked to obtain a positive result.

## Evidence and limits

Full JSON: `.superpowers/experiments/browser-storage/test-results/report.json`. Validator summary: `.superpowers/sdd/2026-11-13-peerdrop-mvp/task-1-tests.log` (the completion helper replaced its original console log; individual results remain in the full JSON). Raw attachments/traces are ignored local scratch.

This gate proves browser file I/O/recovery/export in the reported runner, not WebRTC transfer, physical Android/iOS, native Files UI, Internet NAT traversal or maximum possible file size. Multi-GiB stress is opt-in via PEERDROP_STRESS=1 and was not run; no product file-size limit is inferred from the 100 MiB fixture. Spike code remains outside src and will not be copied into the product.

## Product export follow-up, 2026-11-17

The separate Task 12 product gate passed native sandbox and real-download export at 8 MiB on Chromium desktop/mobile and WebKit 27.2 desktop/mobile-emulated profiles. Destination artifacts matched independent Node SHA-256. WebKit reported both real sandbox writable handles and real browser downloads; no unsupported branch was used. Measured export read/hash-worker buffers peaked at 1,048,576 bytes. Native picker automation substitutes only destination selection; source verification, stream writes, close, journal and download are real. Cancellation, destination quota/permission/close failures retain the verified source; download remains ExportPending until explicit confirmation.

Evidence: `.superpowers/sdd/2026-11-13-peerdrop-mvp/task-12-e2e-report.json`, `task-12-compat-report.json`, and captured All gate log. Later source-integrity/delete-URL regressions and final-tree acceptance are tracked separately in [MVP acceptance](mvp-acceptance.md). The 100 MiB storage probe, 64 MiB product RTC transfer and 8 MiB product export are different measured paths. None establishes a maximum file size, total browser RAM or physical-device/OS Files support.
