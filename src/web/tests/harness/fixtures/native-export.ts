import type { Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hashFileOnDisk } from './files';
export async function collectDownload<T>(page: Page, filename: string, action: () => Promise<T>) {
  const [download, result] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    action()
  ]);
  const error = await download.failure();
  if (error) throw new Error('Browser download failed');
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await download.saveAs(filename);
  const stat = await fs.stat(filename);
  return { result, path: filename, size: stat.size, sha256: await hashFileOnDisk(filename) };
}
export async function collectSandbox(page: Page, filename: string) {
  try {
    return await collectDownload(page, filename, () =>
      page.evaluate(async () => Reflect.get(window, 'peerDropHarness').downloadSandboxArtifact())
    );
  } finally {
    await page.evaluate(() => Reflect.get(window, 'peerDropHarness').releaseSandboxArtifact());
  }
}
