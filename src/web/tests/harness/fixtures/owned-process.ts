import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

export const ownedProcesses = new Set<OwnedProcess>();
export async function assertFreePort(port: number) {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, '127.0.0.1', () => resolve());
  });
  await new Promise<void>((resolve, reject) =>
    listener.close(error => (error ? reject(error) : resolve()))
  );
}
export class OwnedProcess {
  child?: ChildProcess;
  private exited: Promise<void> = Promise.resolve();
  get running() {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }
  get pid() {
    return this.child?.pid;
  }
  async launch(command: string, args: string[], env: NodeJS.ProcessEnv, log: string) {
    if (this.running) throw new Error('Process already running');
    await fs.mkdir(path.dirname(log), { recursive: true });
    const output = createWriteStream(log, { flags: 'a' });
    this.child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child.stdout!.pipe(output, { end: false });
    this.child.stderr!.pipe(output, { end: false });
    this.exited = new Promise<void>((resolve, reject) => {
      this.child!.once('exit', () => {
        ownedProcesses.delete(this);
        output.end();
        resolve();
      });
      this.child!.once('error', error => {
        ownedProcesses.delete(this);
        output.end();
        reject(error);
      });
    });
    void this.exited.catch(() => {});
    ownedProcesses.add(this);
  }
  async ready(probe: () => Promise<boolean>, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!this.running) throw new Error('Owned process exited before readiness');
      if (await probe().catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Owned process readiness timed out');
  }
  async stop() {
    if (this.running) this.child!.kill('SIGTERM');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.exited,
        new Promise<void>(resolve => {
          timer = setTimeout(() => {
            if (this.running) this.child!.kill('SIGKILL');
            resolve();
          }, 5000);
        })
      ]);
      await this.exited;
    } finally {
      if (timer) clearTimeout(timer);
      ownedProcesses.delete(this);
    }
  }
}
