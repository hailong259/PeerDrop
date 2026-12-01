import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const sdkPin = JSON.parse(await fs.readFile(path.join(root, 'scripts', 'sdk-pin.json'), 'utf8'));
const version = sdkPin.version;
const sdkRid = sdkPin.rid;
const expectedHash = sdkPin.sha512.toLowerCase();
const context = path.join(root, '.cache/runner/docker');
await fs.mkdir(context, { recursive: true });
const target = path.join(context, 'dotnet-sdk.tar.gz');

async function hash(file) {
  const digest = createHash('sha512');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

if ((await hash(target).catch(() => '')) !== expectedHash) {
  const prior = path.join(root, '.cache/downloads/dotnet-sdk-linux.tar.gz');
  if ((await hash(prior).catch(() => '')) === expectedHash) await fs.copyFile(prior, target);
  else {
    const response = await fetch('https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json');
    if (!response.ok) throw new Error('Cannot read Microsoft SDK metadata');
    const metadata = await response.json();
    const sdk = metadata.releases.flatMap(r => r.sdks ?? []).find(s => s.version === version);
    const file = sdk?.files.find(f => f.rid === sdkRid && f.name.endsWith('.tar.gz'));
    if (file?.hash.toLowerCase() !== expectedHash || !file.url.startsWith('https://builds.dotnet.microsoft.com/'))
      throw new Error('SDK publisher/hash mismatch');
    const download = await fetch(file.url, { signal: AbortSignal.timeout(300000) });
    if (!download.ok) throw new Error('SDK download failed: ' + download.status);
    await pipeline(Readable.fromWeb(download.body), createWriteStream(target));
  }
  if ((await hash(target)) !== expectedHash) throw new Error('SDK SHA512 mismatch');
}

await fs.copyFile(path.join(root, 'scripts/browser-test.Dockerfile'), path.join(context, 'Dockerfile'));
const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
const pwVersion = lock.packages?.['node_modules/@playwright/test']?.version;
if (!pwVersion) throw new Error('Cannot resolve @playwright/test version from package-lock.json');
const tag = `peerdrop-tests:pw${pwVersion}-sdk${version}`;
console.log(JSON.stringify({ context, sdk: version, sdkSha512: expectedHash, playwright: pwVersion, tag, verified: true }));
