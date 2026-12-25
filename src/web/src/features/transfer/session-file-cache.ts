/**
 * Holds in-memory File references and the chosen receive directory for the current remote peer, so
 * reconnects and re-pairs with the same peer can auto-resume without re-picking files. The cache
 * resets when the remote actor changes and on explicit user close (`clear`).
 */
export class SessionFileCache {
  private activeActorId = '';
  private files = new Map<string, File>();
  private receiveDirectory: FileSystemDirectoryHandle | null = null;

  private ensureActor(remoteActorId: string): void {
    if (this.activeActorId !== remoteActorId) {
      this.files.clear();
      this.receiveDirectory = null;
      this.activeActorId = remoteActorId;
    }
  }

  rememberFiles(
    remoteActorId: string,
    entries: readonly { transferId: string }[],
    files: readonly File[]
  ): void {
    if (!remoteActorId) return;
    this.ensureActor(remoteActorId);
    for (let i = 0; i < entries.length && i < files.length; i++) {
      const entry = entries[i];
      const file = files[i];
      if (!entry?.transferId || !file) continue;
      this.files.set(entry.transferId, file);
    }
  }

  getFile(remoteActorId: string, transferId: string): File | undefined {
    if (!remoteActorId || !transferId || this.activeActorId !== remoteActorId) return undefined;
    return this.files.get(transferId);
  }

  setReceiveDirectory(remoteActorId: string, dir: FileSystemDirectoryHandle | null): void {
    if (!remoteActorId) return;
    if (!dir) {
      if (this.activeActorId === remoteActorId) {
        this.receiveDirectory = null;
      }
      return;
    }
    this.ensureActor(remoteActorId);
    this.receiveDirectory = dir;
  }

  getReceiveDirectory(remoteActorId: string): FileSystemDirectoryHandle | null {
    if (!remoteActorId || this.activeActorId !== remoteActorId) return null;
    return this.receiveDirectory;
  }

  /** Drops every remembered file and directory. Called on explicit user close. */
  clear(): void {
    this.files.clear();
    this.receiveDirectory = null;
    this.activeActorId = '';
  }
}
