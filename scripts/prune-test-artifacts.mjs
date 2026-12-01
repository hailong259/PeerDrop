import fs from 'node:fs/promises';
import path from 'node:path';

const keep = Math.max(0, Number.parseInt(process.argv[2] ?? '3', 10) || 3);
const root = path.resolve(import.meta.dirname, '..');
const targets = [
  path.join(root, 'test-artifacts', 'runs'),
  path.join(root, 'test-artifacts', 'compose')
];

let removed = 0;
for (const dir of targets) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') continue;
    throw error;
  }

  const dirs = await Promise.all(
    entries
      .filter(entry => entry.isDirectory())
      .map(async entry => {
        const fullPath = path.join(dir, entry.name);
        const stat = await fs.stat(fullPath);
        return { fullPath, mtimeMs: stat.mtimeMs };
      })
  );

  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of dirs.slice(keep)) {
    await fs.rm(stale.fullPath, { recursive: true, force: true });
    removed++;
  }
}

if (removed > 0) {
  console.log(`Pruned ${removed} stale test-artifact run directory(s).`);
}
