import {
  chromium,
  webkit,
  type BrowserContext,
  type BrowserContextOptions,
  type Page
} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

export class PeerPair {
  private constructor(
    public owner: Page,
    public guest: Page,
    public ownerContext: BrowserContext,
    public guestContext: BrowserContext,
    readonly ownerSockets: string[],
    readonly guestSockets: string[]
  ) {}
  static async create(
    origin: string,
    browserName: 'chromium' | 'webkit',
    options: BrowserContextOptions,
    profileRoot: string,
    beforeLoad?: (page: Page) => Promise<unknown>
  ) {
    const engine = browserName === 'webkit' ? webkit : chromium;
    const contexts: BrowserContext[] = [];
    try {
      for (const name of ['owner', 'guest']) {
        const profile = path.resolve(profileRoot, name);
        if (!profile.startsWith(path.resolve(profileRoot) + path.sep))
          throw new Error('Profile escaped owned root');
        await fs.mkdir(profile, { recursive: true });
        contexts.push(
          await engine.launchPersistentContext(profile, {
            ...options,
            headless: true,
            ignoreHTTPSErrors:
              process.env.PEERDROP_IGNORE_HTTP_ERRORS === 'true' ||
              options.ignoreHTTPSErrors === true,
            acceptDownloads: true
          })
        );
      }
      const [ownerContext, guestContext] = contexts;
      if (!ownerContext || !guestContext) throw new Error('Expected owner and guest contexts');
      const owner = ownerContext.pages()[0];
      const guest = guestContext.pages()[0];
      if (!owner || !guest) throw new Error('Expected owner and guest pages');
      const ownerSockets: string[] = [];
      const guestSockets: string[] = [];
      owner.on('websocket', socket => ownerSockets.push(socket.url()));
      guest.on('websocket', socket => guestSockets.push(socket.url()));
      if (beforeLoad) await Promise.all([beforeLoad(owner), beforeLoad(guest)]);
      await Promise.all([owner.goto(origin), guest.goto(origin)]);
      return new PeerPair(owner, guest, ownerContext, guestContext, ownerSockets, guestSockets);
    } catch (error) {
      await Promise.allSettled(contexts.map(context => context.close()));
      throw error;
    }
  }
  async dispose() {
    await Promise.all([this.ownerContext.close(), this.guestContext.close()]);
  }
}

export async function joinViaInvitation(owner: Page, guest: Page) {
  const invite = await owner.getByTestId('invitation-link').getAttribute('href');
  if (!invite) throw new Error('Missing invitation URL');
  await guest.goto(invite);
}
