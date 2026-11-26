import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const run = promisify(execFile),
  repoRoot = path.resolve(import.meta.dirname, '../../../..');
test('central_package_and_compose_inputs_are_hashed_and_changes_invalidate_source_verification', async () => {
  const owned = await fs.mkdtemp(path.join(os.tmpdir(), 'peerdrop-evidence-')),
    checkout = path.join(owned, 'checkout');
  try {
    const globalConfig = path.join(owned, 'empty-global'),
      hooks = path.join(owned, 'hooks');
    await fs.writeFile(globalConfig, '');
    await fs.mkdir(hooks);
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
    // Synthetic history belongs only to this disposable fixture, never the MVP checkout.
    await run('git', ['init', '--quiet', checkout], { env });
    await run(
      'git',
      [
        '-c',
        'user.name=PeerDropFixture',
        '-c',
        'user.email=fixture@peerdrop.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=' + hooks.replaceAll('\\', '/'),
        'commit',
        '--allow-empty',
        '--quiet',
        '-m',
        'Owned evidence fixture baseline'
      ],
      { cwd: checkout, env }
    );
    await fs.mkdir(path.join(checkout, 'scripts'), { recursive: true });
    const buildInputs = [
      'Directory.Packages.props',
      'Dockerfile',
      '.dockerignore',
      'compose.yaml',
      'compose.https.yaml'
    ];
    for (const name of ['.gitignore', ...buildInputs, 'scripts/write-test-evidence.mjs'])
      await fs.copyFile(path.join(repoRoot, name), path.join(checkout, name));
    const script = path.join(checkout, 'scripts/write-test-evidence.mjs');
    for (const name of buildInputs) {
      await run(process.execPath, [script, 'capture'], { cwd: checkout, env });
      const manifest = JSON.parse(
        await fs.readFile(
          path.join(checkout, 'test-artifacts/reports/source-manifest.json'),
          'utf8'
        )
      );
      expect(manifest.inputs.some((input: { path: string }) => input.path === name)).toBe(true);
      await fs.appendFile(path.join(checkout, name), '\n');
      const result = await run(process.execPath, [script, 'verify'], { cwd: checkout, env }).then(
        () => ({ success: true, code: 0, stderr: '' }),
        error => ({ success: false, code: error.code, stderr: error.stderr })
      );
      expect(result.success).toBe(false);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Build/test inputs changed during the gate');
    }
  } finally {
    const target = path.resolve(owned),
      parent = path.resolve(os.tmpdir());
    if (
      !target.startsWith(parent + path.sep) ||
      !path.basename(target).startsWith('peerdrop-evidence-')
    )
      throw new Error('Refusing cleanup outside the owned temporary fixture');
    await fs.rm(target, { recursive: true, force: true });
  }
});
