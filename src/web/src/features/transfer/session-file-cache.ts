/**
 * Holds in-memory File references and the latest one-shot interrupted transfer ID for the active pairing session
 * so WebRTC reconnects within the same tab can auto-resume without re-picking files.
 */
export class SessionFileCache {
  private activeSessionId = '';
  private files = new Map<string, File>();
  private interruptedId: string | null = null;

  private ensureSession(sessionId: string): void {
    if (this.activeSessionId !== sessionId) {
      this.files.clear();
      this.interruptedId = null;
      this.activeSessionId = sessionId;
    }
  }

  rememberFiles(
    sessionId: string,
    entries: readonly { transferId: string }[],
    files: readonly File[]
  ): void {
    if (!sessionId) return;
    this.ensureSession(sessionId);
    for (let i = 0; i < entries.length && i < files.length; i++) {
      const { transferId } = entries[i];
      if (!transferId) continue;
      this.files.set(transferId, files[i]);
    }
  }

  getFile(sessionId: string, transferId: string): File | undefined {
    if (!sessionId || !transferId || this.activeSessionId !== sessionId) return undefined;
    return this.files.get(transferId);
  }

  setInterrupted(sessionId: string, transferId: string | null): void {
    if (!sessionId) return;
    if (!transferId) {
      if (this.activeSessionId === sessionId) {
        this.interruptedId = null;
      }
      return;
    }
    this.ensureSession(sessionId);
    this.interruptedId = transferId;
  }

  consumeInterrupted(sessionId: string): string | null {
    if (!sessionId || this.activeSessionId !== sessionId) return null;
    const id = this.interruptedId;
    this.interruptedId = null;
    return id;
  }

  clearSession(sessionId?: string): void {
    if (sessionId === undefined || this.activeSessionId === sessionId) {
      this.files.clear();
      this.interruptedId = null;
      this.activeSessionId = '';
    }
  }
}
