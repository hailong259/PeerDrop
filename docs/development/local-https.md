# Local HTTPS cho automated browser tests

Verification chạy trong disposable Linux browser runner, không yêu cầu thiết bị vật lý và không sửa certificate store của Windows/user.

## Feasibility probe

- Runner: `mcr.microsoft.com/playwright:v1.65.0-noble`, Docker Linux engine.
- Probe origin: `https://localhost:46100`, giữ nguyên qua browser close/relaunch.
- Mỗi lần chạy sinh test CA và localhost leaf certificate mới; chỉ trust trong CA/NSS stores của container đang sở hữu.
- Node readiness dùng `NODE_EXTRA_CA_CERTS` của test CA. Browser không dùng `ignoreHTTPSErrors` hoặc blanket certificate bypass.
- Profile browser là thư mục riêng theo test trong container `/tmp/peerdrop-profiles`; Playwright tự launch/close/relaunch. Khi container kết thúc, các profile đó bị hủy cùng container.
- Test keys/artifacts nằm trong ignored `.superpowers/experiments/browser-storage/`, không đưa vào source/commit.

Windows command, chạy tại implementation worktree:

```powershell
pwsh.exe -NoProfile -NonInteractive -File .superpowers/sdd/2026-11-13-peerdrop-mvp/run-probe.ps1
```

Probe chỉ kiểm tra file I/O/recovery/export trong browser runner. Nó không phải file-transfer product, không kiểm tra Internet NAT traversal và không chứng nhận iOS/Android native.

## Phát hiện runtime quan trọng

Trong Playwright WebKit 27.2/Linux đã thử, context tạm có API OPFS nhưng `getDirectory()` trả UnknownError; owned persistent context có OPFS/sync handle hoạt động. Storage/reopen tests vì vậy dùng persistent profile, độc lập giữa các test. Không được thay lỗi runtime này bằng mock storage rồi công bố positive support.

Product harness ở Task 5 sẽ có TLS/profile lifecycle fixtures riêng theo cùng ranh giới cô lập; không copy code spike vào product.

## Local application toolchain

Pins: SDK 10.0.115 / ASP.NET 10.0.15, Node 22.15.0, npm 11.2.0. Install the Windows x64 SDK ZIP from Microsoft's .NET 10 release metadata into ignored `.dotnet`; verify the archive's SHA-512 against its metadata entry before extracting. The implementation's archive metadata is retained in `.superpowers/downloads/sdk-metadata.json`. No global SDK, runtime or certificate-store changes are required. `scripts/dotnet.ps1` sets `DOTNET_ROOT` for its process and uses this SDK.

```powershell
pwsh -NoProfile -NonInteractive -File scripts/dotnet.ps1 build PeerDrop.slnx
npm.cmd ci
npm.cmd run typecheck --workspace @peerdrop/web
npm.cmd run build --workspace @peerdrop/web
pwsh -NoProfile -File scripts/Start-Local.ps1 -PublicOrigin https://localhost:5173 -CertPem C:/path/localhost.crt -KeyPem C:/path/localhost.key -StunUrls stun:your-authorized-server:3478
```

The frontend serves HTTPS on the configured PublicOrigin port (default 5173), proxies API/hub/health to HTTP loopback 5080, and forwards host/protocol. The backend trusts loopback proxies only and validates the public Host and exact Origin. Supply a certificate already trusted by the browser runtime, with SANs for the chosen hostname; the script does not install trust or generate keys. Stop the frontend to stop its owned backend process. STUN is configuration supplied by the operator; no TURN endpoint is accepted. An empty STUN list supports local host candidates only.

Server tests use xUnit 4's officially supported `xunit.v3.mtp-off` package and VSTest, preserving CLI filters on SDK 10. Package locks record resolved dependencies; the ASP.NET packages use 10.0.15 because 10.0.11 has GHSA-334f-vvp4-7g6p. Browser runtime and device evidence is reported separately from builds.

Implementation runner history: Windows subprocess builds initially stalled through WSL console handling. Native Windows execution with literal arguments and terminal logging disabled subsequently passed all 46 server tests on 2026-11-17; the owned Linux SDK also runs the same server gates. No .NET 8 result is substituted for .NET 10. Windows Node 22.15.0/npm 11.2.0 resolves the exact frontend pins without peer conflicts and runs typecheck/build.

## Product test runner

```powershell
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer All
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer Harness -BasePort 46100
pwsh -NoProfile -NonInteractive -File scripts/Test-Local.ps1 -Layer E2E -TestFiles pairing.spec.ts
```

Requires local Docker Desktop in Linux-container mode, Windows Node and PowerShell 7. The script automatically prepares the exact Playwright 1.65.0/Linux SDK 10.0.115 image, verifies Microsoft's SDK SHA-512, and runs the selected gate. It installs dependencies inside a disposable anonymous volume; Windows node_modules remains intact. The runner creates and trusts a one-day CA only inside its own container, copies its entry script before execution, and removes the container and its anonymous profile/dependency volumes on exit. It does not touch Windows/user trust stores or attach an existing dev server. Container Node is 26.13.1; frontend pins are also checked on the host Node version above.

Each test owns an HTTP loopback backend and HTTPS static frontend/proxy. Readiness requires the expected service/instance ID, startup is bounded at 30 seconds, and teardown kills only those owned children. Browser profiles remain stable inside a test and are separate between peers/tests. The test-only module host is a separate test build input and is absent from the normal production output. The frontend's WebSocket proxy is exercised by real SignalR traffic.

The container also owns D-Bus, Avahi and NSS mDNS support. WebKit's GLib port uses the system Avahi service to register private ICE `.local` hostnames ([implementation](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/NetworkProcess/glib/NetworkMDNSRegisterGLib.cpp)). Without these dependencies, both a minimal native WebRTC pair and the product controller timed out; with them, both opened real DataChannels on desktop and mobile-emulated WebKit 27.2. The runner waits for bus readiness before starting Avahi and removes both services with its container. It does not rewrite candidates, grant media permissions, mock RTC, or configure TURN. This is local native-runtime evidence, not Internet NAT or iOS-device certification.

Outputs are local ignored `test-artifacts/`: per-layer JSON under `reports/`, failure traces/screenshots, per-run redacted server/frontend logs, and capability manifests in compatibility attachments. Synthetic file and ephemeral actor data stay local. `-Layer All` is fail-fast and retries are zero; its current tests are a phase gate, not proof that later unimplemented MVP features work. No physical device, native OS dialog or Internet-NAT gate is required.

For HTTP cookie fixtures, the injected clock starts from current UTC because the native CookieContainer independently checks wall-clock expiry. Tests still advance the injected clock explicitly; direct domain tests can use a fixed initial timestamp.
