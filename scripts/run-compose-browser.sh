#!/usr/bin/env bash
set -euo pipefail
source /workspace/scripts/lib/certs.sh
mode=$1
if [[ "$mode" == certs ]]; then
  generate_test_ca_and_leaf /certs 'PeerDrop Compose test CA'
  rm -f /certs/ca.key /certs/localhost.csr /certs/leaf.ext /certs/ca.srl
  chmod 644 /certs/localhost.key
  exit
fi
if [[ "$mode" == https ]]; then
  ca=/compose-evidence/certs/ca.crt
  trust_test_ca "$ca" 'peerdrop-compose'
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
