import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OwnedProcess, assertFreePort } from './owned-process';
export class FrontendProcess extends OwnedProcess {
  constructor(
    readonly port: number,
    readonly backendOrigin: string,
    readonly runId: string,
    readonly artifactRoot: string,
    readonly failStartup = false
  ) {
    super();
  }
  get origin() {
    return `https://localhost:${this.port}`;
  }
  async start() {
    await assertFreePort(this.port);
    const root = path.resolve(import.meta.dirname, '../../../../..');
    const args = this.failStartup
      ? ['-e', 'process.exit(8)']
      : [
          fileURLToPath(new URL('./frontend-server.mjs', import.meta.url)),
          String(this.port),
          path.join(root, 'test-artifacts/web'),
          this.backendOrigin,
          this.runId
        ];
    await this.launch(process.execPath, args, {}, path.join(this.artifactRoot, 'frontend.log'));
    try {
      await this.ready(async () => {
        const response = await fetch(this.origin + '/_harness/ready', {
          signal: AbortSignal.timeout(1000)
        });
        const value = await response.json();
        return response.ok && value.service === 'PeerDropFrontend' && value.runId === this.runId;
      });
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
}
