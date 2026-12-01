import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseKeepCount(rawArg) {
  if (rawArg === undefined) return 3;
  if (!/^\d+$/.test(rawArg)) {
    throw new Error(`Invalid keep count "${rawArg}": expected a non-negative integer.`);
  }
  return Number.parseInt(rawArg, 10);
}

export async function pruneTestArtifacts({
  root = path.resolve(import.meta.dirname, '..'),
  keep = 3,
  logger = console,
  rmImpl = fs.rm
} = {}) {
  const targets = [
    path.join(root, 'test-artifacts', 'runs'),
    path.join(root, 'test-artifacts', 'compose')
  ];

  let removed = 0;
  for (const dir of targets) {
    let dirStat;
    try {
      dirStat = await fs.lstat(dir);
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }

    if (dirStat.isSymbolicLink()) {
      logger.warn(`Skipping ${dir}: target is a symlink.`);
      continue;
    }

    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }

    const dirs = (
      await Promise.all(
        entries
          .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
          .map(async entry => {
            const fullPath = path.join(dir, entry.name);
            const stat = await fs.lstat(fullPath);
            if (stat.isSymbolicLink()) return null;
            return { fullPath, mtimeMs: stat.mtimeMs };
          })
      )
    ).filter(Boolean);

    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of dirs.slice(keep)) {
      try {
        await rmImpl(stale.fullPath, { recursive: true, force: true });
        removed++;
      } catch (error) {
        if (error?.code === 'EBUSY') {
          logger.warn(`Could not prune ${stale.fullPath} (EBUSY); continuing.`);
          continue;
        }
        throw error;
      }
    }
  }

  if (removed > 0) {
    logger.log(`Pruned ${removed} stale test-artifact run directory(s).`);
  }

  return { removed };
}

const isEntrypoint =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  try {
    const keep = parseKeepCount(process.argv[2]);
    await pruneTestArtifacts({ keep });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
