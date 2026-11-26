import { test, expect } from './fixtures/local-app';
import { LocalApp } from './fixtures/local-app';
import { ownedProcesses } from './fixtures/owned-process';
import fs from 'node:fs/promises';

test('dispose_stops_owned_processes_and_browser_contexts', async ({ app }) => {
  const peers = await app.createPeers();
  expect(app.backend.running).toBe(true);
  expect(app.frontend.running).toBe(true);
  await app.dispose();
  expect(app.backend.running, 'backend process must stop on dispose').toBe(false);
  expect(app.frontend.running).toBe(false);
  expect(peers.owner.isClosed()).toBe(true);
  expect(peers.guest.isClosed()).toBe(true);
  expect(ownedProcesses.size).toBe(0);
});

test('startup_failure_rolls_back_started_backend', async ({ app }) => {
  const broken = new LocalApp({
    ...app.options,
    basePort: app.options.basePort + 10,
    failFrontend: true
  });
  try {
    await expect(broken.start()).rejects.toThrow('before readiness');
    expect(broken.backend.running, 'failed frontend startup must roll back backend').toBe(false);
  } finally {
    await broken.forceCleanup();
  }
});

test('contexts_have_independent_credentials_and_storage', async ({ app }) => {
  const peers = await app.createPeers();
  for (const page of [peers.owner, peers.guest])
    await expect(page.getByTestId('control-status')).toHaveAttribute('data-state', 'connected');
  const bootstrap = () => fetch('/api/actor').then(r => r.json());
  const owner = await peers.owner.evaluate(bootstrap);
  const guest = await peers.guest.evaluate(bootstrap);
  expect(owner.actorId).not.toBe(guest.actorId);
  await peers.owner.evaluate(() => localStorage.setItem('harness-isolation', 'owner'));
  expect(await peers.guest.evaluate(() => localStorage.getItem('harness-isolation'))).toBeNull();
  expect(
    (await peers.ownerContext.cookies()).find(c => c.name === '__Host-peerdrop')?.httpOnly
  ).toBe(true);
});

test('backend_restart_preserves_frontend_origin_and_page', async ({ app }) => {
  const peers = await app.createPeers();
  const url = peers.owner.url();
  const instance = app.backend.instanceId;
  await peers.owner.evaluate(() => Object.assign(window, { lifecycleMarker: 'retained' }));
  await app.backend.restart();
  expect(app.backend.instanceId).not.toBe(instance);
  expect(peers.owner.url()).toBe(url);
  expect(await peers.owner.evaluate(() => Reflect.get(window, 'lifecycleMarker'))).toBe('retained');
  const health = await peers.owner.evaluate(() => fetch('/health/ready').then(r => r.json()));
  expect(health.instanceId).toBe(app.backend.instanceId);
});

test('assertion_failure_still_runs_teardown_and_releases_ports', async ({ app }) => {
  const isolated = new LocalApp({ ...app.options, basePort: app.options.basePort + 10 });
  try {
    await isolated.start();
    await isolated.createPeers();
    await expect(
      (async () => {
        try {
          throw new Error('synthetic assertion failure');
        } finally {
          await isolated.dispose();
        }
      })()
    ).rejects.toThrow('synthetic assertion failure');
    expect(isolated.backend.running).toBe(false);
    expect(isolated.frontend.running).toBe(false);
    const next = new LocalApp({ ...app.options, basePort: app.options.basePort + 10 });
    try {
      await next.start();
      expect(next.backend.running).toBe(true);
    } finally {
      await next.forceCleanup();
    }
  } finally {
    await isolated.forceCleanup();
  }
});

test('new_fixture_has_no_previous_actor_or_opfs_lock', async ({ app }) => {
  const peers = await app.createPeers();
  await expect(peers.owner.getByTestId('control-status')).toHaveAttribute(
    'data-state',
    'connected'
  );
  const previousActor = await peers.owner.evaluate(() => fetch('/api/actor').then(r => r.json()));
  await peers.owner.goto(app.origin + '/tests/harness/host.html');
  await peers.owner.evaluate(async () => {
    await Reflect.get(window, 'peerDropHarness').holdLock('fixture-lock');
  });
  await app.dispose();
  expect(peers.owner.isClosed()).toBe(true);
  const next = new LocalApp({ ...app.options });
  try {
    await next.start();
    const fresh = await next.createPeers();
    await expect(fresh.owner.getByTestId('control-status')).toHaveAttribute(
      'data-state',
      'connected'
    );
    const freshActor = await fresh.owner.evaluate(() => fetch('/api/actor').then(r => r.json()));
    expect(freshActor.actorId).not.toBe(previousActor.actorId);
    await fresh.owner.goto(next.origin + '/tests/harness/host.html');
    await expect(
      fresh.owner.evaluate(async () => {
        await Reflect.get(window, 'peerDropHarness').holdLock('fixture-lock');
        return true;
      })
    ).resolves.toBe(true);
  } finally {
    await next.forceCleanup();
  }
});
test('reopen_preserves_owned_profiles_replaces_contexts_and_disposes_every_generation', async ({
  app
}) => {
  const first = await app.createPeers();
  await first.owner.evaluate(() => localStorage.setItem('reopen-marker', 'owned-owner'));
  const origin = app.origin,
    second = await app.reopenPeers(first);
  expect(first.owner.isClosed()).toBe(true);
  expect(first.guest.isClosed()).toBe(true);
  expect(second.ownerContext).not.toBe(first.ownerContext);
  expect(second.owner.url()).toBe(origin + '/');
  expect(await second.owner.evaluate(() => localStorage.getItem('reopen-marker'))).toBe(
    'owned-owner'
  );
  expect(await second.guest.evaluate(() => localStorage.getItem('reopen-marker'))).toBeNull();
  await app.dispose();
  expect(second.owner.isClosed()).toBe(true);
  expect(second.guest.isClosed()).toBe(true);
  expect(ownedProcesses.size).toBe(0);
  await expect(fs.stat(app.profileRoot)).rejects.toMatchObject({ code: 'ENOENT' });
});
