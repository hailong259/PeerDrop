import { joinViaInvitation } from './peer-pair';
import { expect, type Page, type BrowserContext } from '@playwright/test';
import type { LocalApp } from './local-app';
import type { PeerPair } from './peer-pair';
export async function pairUi(app: LocalApp, existing?: PeerPair) {
  const peers = existing ?? (await app.createPeers());
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  for (const page of [peers.owner, peers.guest]) {
    await expect(page.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');
    await chooseSandboxDirectory(page);
  }
  return peers;
}
export async function chooseAndOffer(page: Page, filename: string) {
  const startNew = page.getByRole('button', { name: 'Start new transfer', exact: true });
  if (await startNew.isVisible()) await startNew.click();
  const picker = page.getByLabel('Choose files to send', { exact: true });
  await expect(picker).toBeEnabled();
  await picker.setInputFiles(filename);
  await page.getByTestId('send-batch').click();
}
export async function chooseSandboxDirectory(page: Page) {
  await page.evaluate(() => Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'sandbox'));
}
export async function acceptBatch(page: Page) {
  await chooseSandboxDirectory(page);
  await page.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true }).click();
}
export async function openRecovery(page: Page) {
  await expect(page.getByTestId('resume-banner-region')).toBeVisible();
}
export async function openLocalFiles(page: Page) {
  const toggle = page.getByText('Manage local data', { exact: true });
  if ((await toggle.count()) > 0 && (await toggle.isVisible())) {
    if (!(await toggle.evaluate(summary => (summary.parentElement as HTMLDetailsElement).open)))
      await toggle.click();
  }
}
export async function expectVerified(page: Page) {
  await expect(
    page.locator(
      '[data-testid="batch-stage"][data-stage="done"], [data-testid="transfer-stage"][data-stage="verified"], [data-testid="transfer-stage"][data-stage="saved"]'
    )
  ).toHaveCount(1, { timeout: 30000 });
}
export async function downloadDirectoryFile(page: Page, name: string) {
  return page.evaluate(async name => {
    const directory = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('peerdrop-receive-sandbox');
    const file = await (await directory.getFileHandle(name)).getFile();
    const url = URL.createObjectURL(file),
      link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.addEventListener('pagehide', () => URL.revokeObjectURL(url), { once: true });
  }, name);
}
export async function storedFile(context: BrowserContext, origin: string, name: string) {
  const tab = await context.newPage();
  try {
    await tab.goto(origin + '/tests/harness/host.html');
    return await tab.evaluate(async name => {
      const h = Reflect.get(window, 'peerDropHarness');
      for (let attempt = 0; attempt < 25; attempt++) {
        try {
          await h.initStorage();
          const records = await h.storage.list();
          const record = records.find(
            (value: { manifest: { name: string } }) => value.manifest.name === name
          );
          if (!record) return null;
          return { stage: record.stage, ...(await h.storageSnapshot(record.manifest.transferId)) };
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : undefined;
          const errName = error instanceof Error ? error.name : undefined;
          if (attempt < 24 && (message === 'STORAGE_LOCKED' || errName === 'StorageError')) {
            await new Promise(r => setTimeout(r, 150));
            continue;
          }
          throw error;
        }
      }
      return null;
    }, name);
  } finally {
    await tab.close();
  }
}
export async function observeNativeSends(page: Page) {
  await page.addInitScript(() => {
    const counts = { binary: 0, channels: [] as RTCDataChannel[] };
    Object.assign(window, { __PEERDROP_OBSERVED__: counts });
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (label, options) {
      const channel = create.call(this, label, options);
      counts.channels.push(channel);
      const send = channel.send.bind(channel);
      channel.send = ((value: unknown) => {
        if (value instanceof ArrayBuffer) counts.binary++;
        send(value as string);
      }) as RTCDataChannel['send'];
      return channel;
    };
  });
}
