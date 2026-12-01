import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const scriptPath = path.resolve(import.meta.dirname, 'prune-test-artifacts.mjs');

test('rejects negative or non-numeric keep argument with clear error', async () => {
  for (const badArg of ['-1', 'abc', '1.5', '']) {
    await assert.rejects(
      () => execFileAsync(process.execPath, [scriptPath, badArg]),
      err => {
        assert.notEqual(err.code, 0);
        assert.match(String(err.stderr), /keep.*non-negative integer|invalid/i);
        return true;
      }
    );
  }
});

test('skips runs when it is a symlink/junction and never deletes target entries', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'peerdrop-prune-sym-'));
  try {
    const outsideTarget = path.join(tmp, 'outside-target');
    const oldRun = path.join(outsideTarget, 'run-old');
    await fs.mkdir(oldRun, { recursive: true });
    await fs.mkdir(path.join(tmp, 'test-artifacts'), { recursive: true });
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(outsideTarget, path.join(tmp, 'test-artifacts', 'runs'), symlinkType);

    const { pruneTestArtifacts } = await import('./prune-test-artifacts.mjs');
    const warnings = [];
    await pruneTestArtifacts({
      root: tmp,
      keep: 0,
      logger: { log: () => {}, warn: msg => warnings.push(msg) }
    });

    await fs.access(oldRun);
    assert.ok(warnings.some(w => /symlink/i.test(w)));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('warns on EBUSY without failing and continues pruning remaining directories', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'peerdrop-prune-ebusy-'));
  try {
    const runsDir = path.join(tmp, 'test-artifacts', 'runs');
    const dirA = path.join(runsDir, 'run-a');
    const dirB = path.join(runsDir, 'run-b');
    const dirC = path.join(runsDir, 'run-c');
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    await fs.mkdir(dirC, { recursive: true });

    const now = Date.now() / 1000;
    await fs.utimes(dirA, now - 300, now - 300);
    await fs.utimes(dirB, now - 200, now - 200);
    await fs.utimes(dirC, now - 100, now - 100);

    const { pruneTestArtifacts } = await import('./prune-test-artifacts.mjs');
    const warnings = [];
    const ebusyPaths = new Set();
    const res = await pruneTestArtifacts({
      root: tmp,
      keep: 1,
      logger: { log: () => {}, warn: msg => warnings.push(msg) },
      rmImpl: async (target, opts) => {
        if (target.endsWith('run-b')) {
          ebusyPaths.add(target);
          const err = new Error('resource busy or locked');
          err.code = 'EBUSY';
          throw err;
        }
        return fs.rm(target, opts);
      }
    });

    assert.equal(ebusyPaths.size, 1);
    assert.ok(warnings.some(w => /EBUSY/i.test(w)));
    assert.equal(res.removed, 1);
    await assert.rejects(() => fs.access(dirA));
    await fs.access(dirC);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
