import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { OwnedProcess, assertFreePort } from './owned-process';
export class BackendProcess extends OwnedProcess {
  instanceId = randomUUID();
  private clockOffset = 0;
  get clockFile() {
    return path.join(this.artifactRoot, 'server-clock-offset.txt');
  }
  constructor(
    readonly port: number,
    readonly publicOrigin: string,
    readonly artifactRoot: string
  ) {
    super();
  }
  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }
  async start() {
    await assertFreePort(this.port);
    this.instanceId = randomUUID();
    const dll = process.env.PEERDROP_BACKEND_DLL;
    if (!dll) throw new Error('PEERDROP_BACKEND_DLL is required; use the isolated test runner');
    await fs.mkdir(this.artifactRoot, { recursive: true });
    await fs.writeFile(this.clockFile, String(this.clockOffset));
    await this.launch(
      'dotnet',
      [dll, '--urls', this.origin],
      {
        ASPNETCORE_ENVIRONMENT: 'Testing',
        ASPNETCORE_CONTENTROOT: path.dirname(dll),
        PeerDrop__PublicOrigin: this.publicOrigin,
        PeerDrop__InstanceId: this.instanceId,
        PeerDrop__TestClockFile: this.clockFile
      },
      path.join(this.artifactRoot, 'backend.log')
    );
    try {
      await this.ready(async () => {
        const response = await fetch(this.origin + '/health/ready', {
          signal: AbortSignal.timeout(1000)
        });
        const value = await response.json();
        return response.ok && value.service === 'PeerDrop' && value.instanceId === this.instanceId;
      });
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
  async restart() {
    await this.stop();
    await this.start();
  }
  async advanceClock(seconds: number) {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || this.clockOffset + seconds > 604800)
      throw new Error('Invalid owned test clock offset');
    this.clockOffset += seconds;
    const temporary = this.clockFile + '.next';
    await fs.writeFile(temporary, String(this.clockOffset));
    await fs.rename(temporary, this.clockFile);
  }
}
