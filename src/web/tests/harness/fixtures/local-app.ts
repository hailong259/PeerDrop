import {
  test as base,
  expect,
  chromium,
  webkit,
  type BrowserContextOptions,
  type BrowserContext,
  type Page
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { BackendProcess } from './backend-process';
import { FrontendProcess } from './frontend-process';
import { PeerPair } from './peer-pair';
import { requireTls } from './tls';

export interface LocalAppOptions {
  basePort: number;
  browserName: 'chromium' | 'webkit';
  contextOptions: BrowserContextOptions;
  failFrontend?: boolean;
}
const artifactBase = path.resolve(import.meta.dirname, '../../../../../test-artifacts');
export class LocalApp {
  readonly runId = randomUUID();
  readonly artifactRoot = path.join(artifactBase, 'runs', this.runId);
  readonly profileRoot = path.join(artifactBase, 'profiles', this.runId);
  readonly origin: string;
  readonly backend: BackendProcess;
  readonly frontend: FrontendProcess;
  private peers = new Set<PeerPair>();
  private extraContexts = new Set<BrowserContext>();
  beforePeerLoad?: (page: Page) => Promise<unknown>;
  browserVersion: string | null = null;
  constructor(readonly options: LocalAppOptions) {
    this.origin = `https://localhost:${options.basePort}`;
    this.backend = new BackendProcess(options.basePort + 1, this.origin, this.artifactRoot);
    this.frontend = new FrontendProcess(
      options.basePort,
      this.backend.origin,
      this.runId,
      this.artifactRoot,
      options.failFrontend
    );
  }
  async start() {
    try {
      await requireTls();
      await this.backend.start();
      await this.frontend.start();
      return this;
    } catch (error) {
      await this.forceCleanup();
      throw error;
    }
  }
  async createPeers() {
    const pair = await PeerPair.create(
      this.origin,
      this.options.browserName,
      this.options.contextOptions,
      this.profileRoot,
      this.beforePeerLoad
    );
    this.peers.add(pair);
    this.browserVersion = pair.ownerContext.browser()?.version() ?? null;
    return pair;
  }
  async reopenPeers(pair: PeerPair) {
    if (!this.peers.has(pair)) throw new Error('Cannot reopen unowned peer profiles');
    await pair.dispose();
    this.peers.delete(pair);
    return this.createPeers();
  }
  async createExtraPeer(name: string): Promise<Page> {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid owned profile name');
    const engine = this.options.browserName === 'webkit' ? webkit : chromium;
    const context = await engine.launchPersistentContext(path.join(this.profileRoot, name), {
      ...this.options.contextOptions,
      headless: true,
      ignoreHTTPSErrors: false
    });
    this.extraContexts.add(context);
    const page = context.pages()[0];
    if (!page) throw new Error('Expected extra context page');
    await page.goto(this.origin);
    return page;
  }
  async dispose() {
    await this.forceCleanup();
  }
  async forceCleanup() {
    const results = await Promise.allSettled(
      [...this.peers]
        .map(pair => pair.dispose())
        .concat([...this.extraContexts].map(context => context.close()))
    );
    this.peers.clear();
    this.extraContexts.clear();
    await this.frontend.stop();
    await this.backend.stop();
    const ownedRoot = path.join(artifactBase, 'profiles');
    const target = path.resolve(this.profileRoot);
    if (!target.startsWith(path.resolve(ownedRoot) + path.sep))
      throw new Error('Refusing to remove profile outside owned artifact root');
    await fs.rm(target, { recursive: true, force: true });
    const errors = results.filter(result => result.status === 'rejected');
    if (errors.length)
      throw new AggregateError(errors.map(result => (result as PromiseRejectedResult).reason));
  }
  async captureFailure() {
    for (const [index, pair] of [...this.peers].entries()) {
      await fs.mkdir(this.artifactRoot, { recursive: true });
      for (const [name, page] of [
        ['owner', pair.owner],
        ['guest', pair.guest]
      ] as const)
        if (!page.isClosed())
          await page
            .screenshot({ path: path.join(this.artifactRoot, `${index}-${name}.png`) })
            .catch(() => {});
    }
  }
}
export const test = base.extend<{ app: LocalApp }>({
  app: async ({ browserName }, use, testInfo) => {
    if (browserName !== 'chromium' && browserName !== 'webkit')
      throw new Error('Unsupported test engine');
    const profile = testInfo.project.use;
    const contextOptions: BrowserContextOptions = {
      viewport: profile.viewport,
      isMobile: profile.isMobile,
      hasTouch: profile.hasTouch,
      userAgent: profile.userAgent,
      deviceScaleFactor: profile.deviceScaleFactor
    };
    const app = new LocalApp({
      basePort: Number(process.env.PEERDROP_TEST_BASE_PORT ?? 46100),
      browserName,
      contextOptions
    });
    try {
      await app.start();
      await use(app);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) await app.captureFailure();
      await testInfo.attach('runtime-profile', {
        body: JSON.stringify({
          engine: browserName,
          version: app.browserVersion,
          runnerOS: process.platform,
          profile: testInfo.project.name,
          ...contextOptions
        }),
        contentType: 'application/json'
      });
      await app.dispose();
    }
  }
});
export { expect };
