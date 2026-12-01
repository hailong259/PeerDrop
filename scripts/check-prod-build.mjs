import fs from 'node:fs/promises';
import path from 'node:path';

const distDir = path.resolve(import.meta.dirname, '..', 'src', 'web', 'dist');
const leakedHost = path.join(distDir, 'tests', 'harness', 'host.html');

try {
  await fs.access(leakedHost);
  console.error('Test harness page leaked into production build: tests/harness/host.html');
  process.exit(1);
} catch (error) {
  if ((error)?.code !== 'ENOENT') {
    throw error;
  }
}

const forbiddenPattern =
  /__PEERDROP_TEST_FAULTS__|__PEERDROP_TEST_QR_PNG__|__PEERDROP_TEST_DIRECTORY_MODE__|testPauseAt|testQuotaAt|testBoundary/;

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const files = await walk(distDir);
for (const file of files) {
  const content = await fs.readFile(file, 'utf8');
  const match = content.match(forbiddenPattern);
  if (match) {
    console.error(`Test control leaked into production build (${match[0]}): ${file}`);
    process.exit(1);
  }
}
