import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dockerfile = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');
const sdkMatch =
  /(mcr\.microsoft\.com\/dotnet\/sdk:([0-9]+\.[0-9]+\.[0-9]+)-noble@sha256:[a-f0-9]{64})/.exec(
    dockerfile
  );
if (!sdkMatch) {
  throw new Error(
    'Dockerfile must pin mcr.microsoft.com/dotnet/sdk with an explicit X.Y.Z-noble@sha256:... tag.'
  );
}

const [, sdkImage, version] = sdkMatch;
const context = path.join(root, '.cache/runner/docker');
await fs.mkdir(context, { recursive: true });
await fs.copyFile(path.join(root, 'scripts/browser-test.Dockerfile'), path.join(context, 'Dockerfile'));

const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
const pwVersion = lock.packages?.['node_modules/@playwright/test']?.version;
if (!pwVersion) throw new Error('Cannot resolve @playwright/test version from package-lock.json');

const tag = `peerdrop-tests:pw${pwVersion}-sdk${version}`;
console.log(JSON.stringify({ context, sdk: version, sdkImage, playwright: pwVersion, tag, verified: true }));
