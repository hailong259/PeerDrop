import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const globalJson = JSON.parse(await fs.readFile(path.join(root, 'global.json'), 'utf8'));
const sdkPin = JSON.parse(await fs.readFile(path.join(root, 'scripts', 'sdk-pin.json'), 'utf8'));
const dockerfile = await fs.readFile(path.join(root, 'Dockerfile'), 'utf8');

const globalVersion = globalJson?.sdk?.version;
const pinVersion = sdkPin?.version;
if (!globalVersion || globalVersion !== pinVersion) {
  throw new Error(`SDK mismatch: global.json (${globalVersion}) != sdk-pin.json (${pinVersion}).`);
}

const sdkMatch = /mcr\.microsoft\.com\/dotnet\/sdk:([0-9]+\.[0-9]+\.[0-9]+)-noble@(sha256:[a-f0-9]{64})/.exec(
  dockerfile
);
if (!sdkMatch) {
  throw new Error('Dockerfile must pin mcr.microsoft.com/dotnet/sdk with an explicit X.Y.Z-noble@sha256:... tag.');
}

const [, dockerTagVersion, dockerDigest] = sdkMatch;
const parseSemver = v => v.split('.').map(Number);
const [gMajor, gMinor, gPatch] = parseSemver(globalVersion);
const [dMajor, dMinor, dPatch] = parseSemver(dockerTagVersion);

if (dMajor !== gMajor || dMinor !== gMinor || dPatch < gPatch) {
  throw new Error(
    `Dockerfile SDK ${dockerTagVersion} is incompatible with global.json / sdk-pin.json (${globalVersion}).`
  );
}

if (process.argv.includes('--verify-image')) {
  const ref = `mcr.microsoft.com/dotnet/sdk:${dockerTagVersion}-noble@${dockerDigest}`;
  const actualVersion = execFileSync('docker', ['run', '--rm', ref, 'dotnet', '--version'], {
    encoding: 'utf8'
  }).trim();
  if (actualVersion !== dockerTagVersion) {
    throw new Error(`Dockerfile SDK image reported ${actualVersion}, expected ${dockerTagVersion}.`);
  }
}

console.log(`SDK pin check passed: global.json=${globalVersion}, sdk-pin.json=${pinVersion}, Dockerfile=${dockerTagVersion}.`);
