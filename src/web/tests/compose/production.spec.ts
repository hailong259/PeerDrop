import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { joinViaInvitation } from '../harness/fixtures/peer-pair';
import { collectDownload } from '../harness/fixtures/native-export';

test('production_http_without_certs_and_https_with_test_ca', async ({
  browser,
  request
}, testInfo) => {
  const origin = process.env.PEERDROP_COMPOSE_ORIGIN;
  if (!origin) throw new Error('PEERDROP_COMPOSE_ORIGIN is required');
  const url = new URL(origin);
  const secureContext = url.protocol === 'https:' || url.hostname === 'localhost';
  const deadline = Date.now() + 30000;
  await expect
    .poll(
      async () => {
        try {
          const response = await request.get(origin + '/health/ready', { timeout: 2000 });
          return response.ok() && (await response.json()).service === 'PeerDrop';
        } catch {
          return false;
        }
      },
      { timeout: Math.max(1, deadline - Date.now()) }
    )
    .toBe(true);
  for (const route of ['/api/missing', '/hubs/missing', '/tests/harness/host.html'])
    expect((await request.get(origin + route)).status()).toBe(404);

  const manifestResponse = await request.get(origin + '/manifest.webmanifest');
  expect(manifestResponse.ok()).toBe(true);
  expect(manifestResponse.headers()['content-type']).toContain('application/manifest+json');
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    name: 'PeerDrop',
    display: 'standalone',
    start_url: '/'
  });
  expect(Array.isArray(manifest.icons) && manifest.icons.length).toBeGreaterThanOrEqual(2);
  for (const icon of manifest.icons as { src: string }[]) {
    const iconResponse = await request.get(origin + icon.src);
    expect(iconResponse.ok()).toBe(true);
  }

  const [ownerContext, guestContext] = await Promise.all([
    browser.newContext(),
    browser.newContext({ acceptDownloads: true })
  ]);
  try {
    if (secureContext)
      await guestContext.addInitScript(() => {
        Object.defineProperty(window, 'showDirectoryPicker', {
          configurable: true,
          value: async () => {
            const root = await navigator.storage.getDirectory();
            return root.getDirectoryHandle('compose-receive', { create: true });
          }
        });
      });
    const [owner, guest] = await Promise.all([ownerContext.newPage(), guestContext.newPage()]);
    const cspViolations: string[] = [];
    const pageErrors: string[] = [];
    const sockets = new Map([
      [owner, [] as string[]],
      [guest, [] as string[]]
    ]);
    const workers: string[] = [];
    for (const page of [owner, guest]) {
      page.on('console', msg => {
        if (msg.type() === 'error' && /content security policy|refused to/i.test(msg.text())) {
          cspViolations.push(msg.text());
        }
      });
      page.on('pageerror', err => pageErrors.push(err.message));
      page.on('websocket', socket => sockets.get(page)!.push(socket.url()));
      page.on('worker', worker => workers.push(worker.url()));
    }
    const bootstrap = owner.waitForResponse(
      response =>
        new URL(response.url()).pathname === '/api/actor' && response.request().method() === 'POST'
    );
    await Promise.all([owner.goto(origin), guest.goto(origin)]);
    expect((await bootstrap).ok()).toBe(true);
    expect(await guest.evaluate(() => window.isSecureContext)).toBe(secureContext);
    expect(
      await owner.evaluate(
        () =>
          Reflect.has(window, '__PEERDROP_TEST_FAULTS__') ||
          Reflect.has(window, '__PEERDROP_TEST_QR_PNG__') ||
          Reflect.has(window, '__PEERDROP_TEST_DIRECTORY_MODE__')
      )
    ).toBe(false);
    const assets = await owner
      .locator('script[type="module"][src]')
      .evaluateAll(elements => elements.map(element => (element as HTMLScriptElement).src));
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets)
      expect(await (await request.get(asset)).text()).not.toMatch(
        /__PEERDROP_TEST_|testBoundary|testPauseAt|testQuotaAt/
      );

    if (!secureContext) {
      await guest.getByRole('button', { name: 'Scan QR with camera' }).click();
      await expect(guest.getByText(/Could not open the camera here/)).toBeVisible();
      expect(await guest.evaluate(() => typeof Reflect.get(window, 'showDirectoryPicker'))).toBe(
        'undefined'
      );
    }
    await owner.getByRole('button', { name: 'Create Session' }).click();
    const invite = await owner.getByTestId('invitation-link').getAttribute('href');
    expect(new URL(invite!).origin).toBe(origin);
    expect(new URL(invite!).searchParams.get('code')).toMatch(/^[A-Z0-9]{5}$/);
    await joinViaInvitation(owner, guest);
    for (const page of [owner, guest])
      await expect(page.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');
    for (const urls of sockets.values()) {
      const hubs = urls
        .map(socket => new URL(socket))
        .filter(socket => socket.pathname === '/hubs/peer');
      expect(hubs.length).toBeGreaterThan(0);
      expect(
        hubs.every(socket => socket.protocol === (url.protocol === 'https:' ? 'wss:' : 'ws:'))
      ).toBe(true);
    }
    const credentials = await ownerContext.cookies();
    expect(credentials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: url.protocol === 'https:' ? '__Host-peerdrop' : 'peerdrop-http',
          secure: url.protocol === 'https:',
          httpOnly: true
        }),
        expect.objectContaining({
          name: url.protocol === 'https:' ? '__Host-peerdrop-xsrf' : 'peerdrop-http-xsrf',
          secure: url.protocol === 'https:',
          httpOnly: true
        })
      ])
    );
    const picker = owner.getByLabel('Choose files to send', { exact: true });
    if (!secureContext) {
      await expect(picker).toBeDisabled();
      await expect(guest.locator('[data-error-code="STORAGE_UNSUPPORTED"]')).toBeVisible();
      return;
    }

    const buffer = Buffer.alloc(256 * 1024 + 13, 42),
      name = 'compose-smoke.bin';
    await picker.setInputFiles({ name, buffer, mimeType: 'application/octet-stream' });
    await owner.getByTestId('send-batch').click();
    await guest.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true }).click();
    await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'done', {
      timeout: 20000
    });
    expect(workers.some(worker => /\/assets\/opfs-worker-[\w-]+\.js$/.test(worker))).toBe(true);
    const artifact = await collectDownload(guest, testInfo.outputPath(name), () =>
      guest.evaluate(async filename => {
        const directory = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle('compose-receive');
        const file = await (await directory.getFileHandle(filename)).getFile();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(file);
        link.download = filename;
        link.click();
      }, name)
    );
    expect(artifact.sha256).toBe(createHash('sha256').update(buffer).digest('hex'));
    expect(await readFile(testInfo.outputPath(name))).toEqual(buffer);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([ownerContext.close(), guestContext.close()]);
  }
});
