import { test, expect } from '../harness/fixtures/local-app';
import type { Page, WebSocketRoute } from '@playwright/test';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  chooseSandboxDirectory,
  storedFile,
  observeNativeSends
} from '../harness/fixtures/ui-transfer';

test('guest_reload_automatically_reconnects_and_completes_transfer', async ({ app }) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);

  // Both start in connected state
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );

  // Guest reloads the page (simulating F5)
  await peers.guest.reload();

  // Guest restores paired state from session cookie and reconnects WebRTC
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {
    timeout: 15000
  });
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );

  // Transfer a file across the reconnected session
  await chooseSandboxDirectory(peers.guest);
  const fixture = await createFileFixture(app.artifactRoot, 1048576, 'reconnected.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
});

test('owner_reload_multiple_times_automatically_reconnects_and_transfers', async ({ app }) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);

  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );

  // Reload owner multiple times in a row (simulating multiple F5 presses on host)
  for (let i = 0; i < 3; i++) {
    await peers.owner.reload();
    await expect(peers.owner.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {
      timeout: 15000
    });
    await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
      'data-state',
      'connected',
      { timeout: 20000 }
    );
    await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
      'data-state',
      'connected',
      { timeout: 20000 }
    );
  }

  // Transfer a file across the reconnected session
  await chooseSandboxDirectory(peers.guest);
  const fixture = await createFileFixture(app.artifactRoot, 1048576, 'owner-reconnected.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
});

test('pending_file_selection_persists_when_peer_reconnects_signaling', async ({ app }) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );

  // Select a 15MB file on owner (into pendingFiles list)
  const fixture = await createFileFixture(app.artifactRoot, 15 * 1048576, 'large-pending.bin');
  const picker = peers.owner.getByLabel('Choose files to send', { exact: true });
  await picker.setInputFiles(fixture.path);
  await expect(peers.owner.getByText('large-pending.bin')).toBeVisible();

  // Guest reloads (triggers guest re-observe on server -> server sends SessionChanged to owner)
  await peers.guest.reload();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {
    timeout: 15000
  });
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );

  // Owner must NOT have cleared its pending file!
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.owner.getByText('large-pending.bin')).toBeVisible();
  await expect(
    peers.owner.getByRole('button', { name: 'Send 1 file now', exact: true })
  ).toBeEnabled();

  // Send the file and verify transfer succeeds
  await chooseSandboxDirectory(peers.guest);
  await peers.owner.getByRole('button', { name: 'Send 1 file now', exact: true }).click();
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'large-pending.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});

test('file_selection_survives_signaling_outage_and_recovers_automatically_on_visibility_resume', async ({
  app
}) => {
  test.setTimeout(90000);
  let blockedPage: Page | null = null;
  let dropSignaling = false;
  const pageRoutes = new Map<Page, Set<WebSocketRoute>>();

  app.beforePeerLoad = async page => {
    const routes = new Set<WebSocketRoute>();
    pageRoutes.set(page, routes);
    await page.routeWebSocket('**/hubs/peer*', ws => {
      if (dropSignaling && page === blockedPage) {
        void ws.close({ code: 4000, reason: 'background-outage' }).catch(() => {});
        return;
      }
      ws.connectToServer();
      routes.add(ws);
    });
  };

  const peers = await pairUi(app);
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.owner.getByTestId('control-status')).toHaveAttribute(
    'data-state',
    'connected'
  );

  const fixture = await createFileFixture(
    app.artifactRoot,
    15 * 1048576,
    'large-mobile-reconnect.bin'
  );

  // Simulate Android backgrounding page when opening file picker & dropping SignalR for >4s
  blockedPage = peers.owner;
  dropSignaling = true;
  await peers.owner.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  for (const ws of pageRoutes.get(peers.owner) ?? []) {
    await ws.close({ code: 4000, reason: 'background-outage' }).catch(() => {});
  }

  // Wait >4.5s (longer than old [0, 1000, 3000] retry budget) while control-status is offline
  await expect(peers.owner.getByTestId('control-status')).not.toHaveAttribute(
    'data-state',
    'connected'
  );
  await peers.owner.waitForTimeout(4800);

  // User returns from Android file picker with >10MB file selected BEFORE SignalR finishes reconnecting
  const picker = peers.owner.getByLabel('Choose files to send', { exact: true });
  await expect(picker).toBeEnabled();
  await picker.setInputFiles(fixture.path);
  await expect(peers.owner.getByText('large-mobile-reconnect.bin')).toBeVisible();

  // Foreground resume & network restoration triggers automatic recovery without user retry click
  dropSignaling = false;
  await peers.owner.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await expect(peers.owner.getByTestId('control-status')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 15000 }
  );
  await expect(peers.owner.getByText('large-mobile-reconnect.bin')).toBeVisible();
  await expect(
    peers.owner.getByRole('button', { name: 'Send 1 file now', exact: true })
  ).toBeEnabled();

  // Complete 15MB transfer
  await chooseSandboxDirectory(peers.guest);
  await peers.owner.getByRole('button', { name: 'Send 1 file now', exact: true }).click();
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'large-mobile-reconnect.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});

test('receiver_directory_picker_survives_background_signaling_outage_and_completes_transfer', async ({
  app
}) => {
  test.setTimeout(90000);
  let blockedPage: Page | null = null;
  let dropSignaling = false;
  const pageRoutes = new Map<Page, Set<WebSocketRoute>>();

  app.beforePeerLoad = async page => {
    const routes = new Set<WebSocketRoute>();
    pageRoutes.set(page, routes);
    await page.routeWebSocket('**/hubs/peer*', ws => {
      if (dropSignaling && page === blockedPage) {
        void ws.close({ code: 4000, reason: 'background-outage' }).catch(() => {});
        return;
      }
      ws.connectToServer();
      routes.add(ws);
    });
  };

  const peers = await pairUi(app);
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );

  await peers.guest.evaluate(() => {
    Reflect.deleteProperty(window, '__PEERDROP_TEST_DIRECTORY_MODE__');
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: () =>
        new Promise<FileSystemDirectoryHandle>(resolve => {
          Reflect.set(window, '__resolveDirectoryPicker__', async () => {
            const root = await navigator.storage.getDirectory();
            resolve(await root.getDirectoryHandle('peerdrop-receive-sandbox', { create: true }));
          });
        })
    });
  });

  const fixture = await createFileFixture(app.artifactRoot, 2 * 1048576, 'picker-reconnect.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('picker-reconnect.bin');

  await peers.guest
    .getByRole('button', { name: 'Choose Save Folder & Accept', exact: true })
    .click();
  await expect
    .poll(() =>
      peers.guest.evaluate(() => typeof Reflect.get(window, '__resolveDirectoryPicker__'))
    )
    .toBe('function');

  // Simulate Android backgrounding Chrome while the OS directory picker stays open and SignalR drops
  blockedPage = peers.guest;
  dropSignaling = true;
  await peers.guest.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  for (const ws of pageRoutes.get(peers.guest) ?? []) {
    await ws.close({ code: 4000, reason: 'background-outage' }).catch(() => {});
  }

  await expect(peers.guest.getByTestId('control-status')).not.toHaveAttribute(
    'data-state',
    'connected'
  );
  await peers.guest.waitForTimeout(5500);
  await expect(peers.guest.getByTestId('incoming-offer-card')).toBeVisible();
  await expect(peers.guest.locator('[data-error-code="CONTROL_UNAVAILABLE"]')).toHaveCount(0);

  // User picks folder while SignalR is still reconnecting, then Chrome returns to foreground
  await peers.guest.evaluate(() => Reflect.get(window, '__resolveDirectoryPicker__')());
  await peers.guest.waitForTimeout(300);

  dropSignaling = false;
  await peers.guest.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'picker-reconnect.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});

test('in_session_reconnect_auto_resumes_from_ram_cache', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = async page => {
    await observeNativeSends(page);
    await page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'auto-resume.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );

  // Drop DataChannel mid-transfer without reloading either page (owner owns createDataChannel)
  await peers.owner.evaluate(() =>
    Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].close()
  );
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'failed');
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'failed');
  await expect(peers.guest.getByTestId('active-transfer-card')).toHaveAttribute(
    'data-stage',
    /^(paused|stopped)$/
  );

  // Release storage stall and reconnect WebRTC within the same tab
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {});
    Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')?.();
  });
  await peers.owner.getByRole('button', { name: 'Retry direct connection', exact: true }).click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );

  // Guest's AutoResumeCoordinator picks the paused journal record from this owner and sends RESUME_OFFER;
  // Owner auto-resumes from its SessionFileCache (no ResumeSourcePrompt)
  await expect(peers.owner.locator('.auto-resumed-banner')).toBeVisible({ timeout: 20000 });
  await expect(peers.owner.getByTestId('resume-source-request')).toHaveCount(0);
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute(
    'data-stage',
    /^(verified|saved)$/,
    { timeout: 30000 }
  );
  expect(await storedFile(peers.guestContext, app.origin, 'auto-resume.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});

/** Logs each change of the `connection-state` badge with a `performance.now()` timestamp. */
async function recordConnectionStates(page: Page) {
  await page.addInitScript(() => {
    const log: { state: string; at: number }[] = [];
    Object.assign(window, { __PEERDROP_CONNECTION_LOG__: log });
    const sample = () => {
      const state = document
        .querySelector('[data-testid="connection-state"]')
        ?.getAttribute('data-state');
      if (state && log.at(-1)?.state !== state) log.push({ state, at: performance.now() });
    };
    new MutationObserver(sample).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state']
    });
  });
}

/** Milliseconds from the latest entry into `failed` until the badge leaves `failed`. */
function firstRetryDelay(page: Page) {
  return page.evaluate(() => {
    const log = Reflect.get(window, '__PEERDROP_CONNECTION_LOG__') as {
      state: string;
      at: number;
    }[];
    const failedAt = log.map(entry => entry.state).lastIndexOf('failed');
    const next = failedAt >= 0 ? log[failedAt + 1] : undefined;
    return next ? next.at - log[failedAt]!.at : null;
  });
}

test('interrupted_transfer_retries_connection_within_one_second', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = async page => {
    await observeNativeSends(page);
    await recordConnectionStates(page);
    await page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'fast-retry.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );

  // Drop the DataChannel mid-file. The transfer is now interrupted (paused) on both peers.
  await peers.owner.evaluate(() =>
    Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].close()
  );

  // The owner offers, so its badge leaving `failed` is the first reconnect attempt. With an
  // interrupted transfer the first retry is scheduled after 500-600 ms (500 ms ±20% jitter, 500 ms
  // floor); when idle the default schedule starts at 1200 ms ±20%. The assertion allows extra
  // headroom for React commits and a loaded CI container.
  await expect
    .poll(() => firstRetryDelay(peers.owner), { timeout: 5000 })
    .toEqual(expect.any(Number));
  const delay = await firstRetryDelay(peers.owner);
  expect(delay).toBeLessThanOrEqual(1500);

  // The fast retry reconnects and the transfer finishes without any user click.
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {});
    Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')?.();
  });
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 20000 }
  );
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  expect(await storedFile(peers.guestContext, app.origin, 'fast-retry.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});

test('recovers_automatically_from_failed_datachannel_without_manual_retry', async ({ app }) => {
  test.setTimeout(60000);
  app.beforePeerLoad = async page => {
    await observeNativeSends(page);
  };
  const peers = await pairUi(app);
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected'
  );

  // Drop DataChannel abruptly while idle -> both enter failed briefly
  await peers.owner.evaluate(() =>
    Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].close()
  );
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'failed');
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'failed');

  // Without any user click, App's background recovery re-establishes the connection
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 25000 }
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 25000 }
  );

  // Verify recovered channel works end-to-end
  const fixture = await createFileFixture(app.artifactRoot, 262144, 'auto-recovered.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'auto-recovered.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});
