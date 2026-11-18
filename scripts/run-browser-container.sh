#!/usr/bin/env bash
set -euo pipefail
layer=${1:-All}
shift || true
# WebKit's GLib port registers private ICE hostnames through the system
# Avahi bus. Both services belong to this disposable container only.
mkdir -p /run/dbus
dbus-daemon --system --nofork --nopidfile >/tmp/peerdrop-dbus.log 2>&1 &
bus_pid=$!
bus_ready=false
for attempt in {1..50}; do
  if dbus-send --system --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames >/dev/null 2>&1; then bus_ready=true; break; fi
  sleep 0.1
done
if test "$bus_ready" != true; then cat /tmp/peerdrop-dbus.log >&2; kill "$bus_pid" 2>/dev/null || true; exit 1; fi
avahi-daemon --no-drop-root --no-chroot --no-rlimits >/tmp/peerdrop-avahi.log 2>&1 &
avahi_pid=$!
trap 'kill "$avahi_pid" "$bus_pid" 2>/dev/null || true' EXIT
mdns_ready=false
for attempt in {1..50}; do
  if dbus-send --system --print-reply --dest=org.freedesktop.Avahi / org.freedesktop.Avahi.Server.GetState >/dev/null 2>&1; then mdns_ready=true; break; fi
  sleep 0.1
done
if test "$mdns_ready" != true; then cat /tmp/peerdrop-dbus.log /tmp/peerdrop-avahi.log >&2; exit 1; fi
certdir=/workspace/test-artifacts/certs
mkdir -p "$certdir" /root/.pki/nssdb /workspace/test-artifacts/vstest /workspace/test-artifacts/reports
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$certdir/ca.key" -out "$certdir/ca.crt" -subj '/CN=PeerDrop isolated test CA' >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -keyout "$certdir/localhost.key" -out "$certdir/localhost.csr" -subj '/CN=localhost' >/dev/null 2>&1
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1\nextendedKeyUsage=serverAuth\n' > "$certdir/leaf.ext"
openssl x509 -req -in "$certdir/localhost.csr" -CA "$certdir/ca.crt" -CAkey "$certdir/ca.key" -CAcreateserial -days 1 -extfile "$certdir/leaf.ext" -out "$certdir/localhost.crt" >/dev/null 2>&1
cp "$certdir/ca.crt" /usr/local/share/ca-certificates/peerdrop-isolated-test.crt
update-ca-certificates >/dev/null 2>&1
certutil -N --empty-password -d sql:/root/.pki/nssdb
certutil -A -n peerdrop-isolated-test -t 'C,,' -i "$certdir/ca.crt" -d sql:/root/.pki/nssdb
export NODE_EXTRA_CA_CERTS="$certdir/ca.crt" PEERDROP_CERT_PEM="$certdir/localhost.crt" PEERDROP_KEY_PEM="$certdir/localhost.key"
export npm_config_cache=/workspace/.superpowers/runner-cache/npm NUGET_PACKAGES=/workspace/.superpowers/runner-cache/nuget
export npm_config_update_notifier=false VSTEST_ARTIFACTS_DIRECTORY=/workspace/test-artifacts/vstest
npm ci --no-audit --no-fund
dotnet build PeerDrop.slnx --artifacts-path /tmp/peerdrop-build -p:RestoreLockedMode=true --nologo
export PEERDROP_BACKEND_DLL=/tmp/peerdrop-build/bin/PeerDrop.Server/debug/PeerDrop.Server.dll
npm run typecheck --workspace @peerdrop/web
npm run build --workspace @peerdrop/web
test ! -f src/web/dist/tests/harness/host.html
if grep -R -E -q '__PEERDROP_TEST_FAULTS__|__PEERDROP_TEST_QR_PNG__|__PEERDROP_TEST_DIRECTORY_MODE__|testPauseAt|testQuotaAt|testBoundary' src/web/dist; then echo 'Test controls leaked into production build' >&2; exit 1; fi
npm run build:test --workspace @peerdrop/web
server_tests() { dotnet test tests/PeerDrop.Server.Tests/PeerDrop.Server.Tests.csproj --artifacts-path /tmp/peerdrop-build --no-build --nologo --logger "trx;LogFileName=server-${layer}.trx" --results-directory /workspace/test-artifacts/reports "$@"; }
unit_tests() { npm run test:unit --workspace @peerdrop/web -- --reporter=default --reporter=json --outputFile=../../test-artifacts/reports/browser-unit.json; }
browser_tests() {
  local suite=$1
  shift
  local result=0
  npm run "$suite" --workspace @peerdrop/web -- "$@" || result=$?
  if test -f test-artifacts/browser-report.json; then cp test-artifacts/browser-report.json "test-artifacts/reports/${suite//:/-}.json"; fi
  return "$result"
}
case "$layer" in
  All) server_tests; unit_tests; browser_tests test:harness "$@"; browser_tests test:integration "$@"; browser_tests test:e2e "$@"; browser_tests test:compat "$@" ;;
  Unit) server_tests --filter Layer=Unit; unit_tests ;;
  Integration) server_tests --filter Layer=Integration; browser_tests test:integration "$@" ;;
  Harness) server_tests --filter Layer=Harness; browser_tests test:harness "$@" ;;
  E2E) browser_tests test:e2e "$@" ;;
  Compatibility) browser_tests test:compat "$@" ;;
  *) echo 'Unknown test layer' >&2; exit 2 ;;
esac
