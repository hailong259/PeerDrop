#!/usr/bin/env bash
set -euo pipefail
mode=$1
if [[ "$mode" == certs ]]; then
  cd /certs
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ca.key -out ca.crt -subj '/CN=PeerDrop Compose test CA' >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -keyout localhost.key -out localhost.csr -subj '/CN=localhost' >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1\nextendedKeyUsage=serverAuth\n' > leaf.ext
  openssl x509 -req -in localhost.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -extfile leaf.ext -out localhost.crt >/dev/null 2>&1
  rm -f ca.key localhost.csr leaf.ext ca.srl
  chmod 644 localhost.key
  exit
fi
if [[ "$mode" == https ]]; then
  ca=/compose-evidence/certs/ca.crt
  cp "$ca" /usr/local/share/ca-certificates/peerdrop-compose.crt
  update-ca-certificates >/dev/null 2>&1
  mkdir -p /root/.pki/nssdb
  certutil -N --empty-password -d sql:/root/.pki/nssdb
  certutil -A -n peerdrop-compose -t 'C,,' -i "$ca" -d sql:/root/.pki/nssdb
  export NODE_EXTRA_CA_CERTS="$ca"
fi
mkdir /tmp/peerdrop-smoke
cd /tmp/peerdrop-smoke
cp /workspace/package{,-lock}.json .
mkdir -p src/web
cp /workspace/src/web/{package.json,playwright.config.ts} src/web/
cp -r /workspace/src/web/tests src/web/
npm ci --no-audit --no-fund
export PLAYWRIGHT_JSON_OUTPUT_FILE="/compose-evidence/$mode-report.json"
npm exec --workspace @peerdrop/web -- playwright test --project=production-compose --output="/compose-evidence/$mode-playwright"
