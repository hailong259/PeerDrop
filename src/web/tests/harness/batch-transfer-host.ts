import { createBatchTransferSession } from '../../src/features/transfer/batch-transfer-session';
import { OpfsClient } from '../../src/features/storage/opfs-client';
import type { SessionView } from '../../src/features/pairing/session-types';
import type { SignalingClient } from '../../src/features/pairing/signalr-client';

type Session = ReturnType<typeof createBatchTransferSession>;
interface BatchHarness {
  rtc: {
    channel?: RTCDataChannel;
    epoch?: string;
    session: SessionView;
    recordMessages: boolean;
    controller: { peerConnection?: RTCPeerConnection };
  };
  control: { actorId: string; signaling: SignalingClient };
  storage?: OpfsClient;
  batchSession?: Session;
  batchDestination?: FileSystemDirectoryHandle;
  releaseClose?: () => void;
}

function holdFirstClose(
  directory: FileSystemDirectoryHandle,
  onHold: (release: () => void) => void
): FileSystemDirectoryHandle {
  let held = false;
  return new Proxy(directory, {
    get(target, key) {
      if (key === 'getFileHandle')
        return async (name: string, options?: FileSystemGetFileOptions) => {
          const file = await target.getFileHandle(name, options);
          return new Proxy(file, {
            get(target, key) {
              if (key === 'createWritable')
                return async () => {
                  const writable = await target.createWritable();
                  return {
                    write: (data: FileSystemWriteChunkType) => writable.write(data),
                    async close() {
                      if (!held) {
                        held = true;
                        await new Promise<void>(onHold);
                      }
                      await writable.close();
                    },
                    abort: (reason: unknown) => writable.abort(reason)
                  };
                };
              const value = Reflect.get(target, key, target);
              return typeof value === 'function' ? value.bind(target) : value;
            }
          });
        };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

export const batchTransferHost = {
  async initBatch(this: BatchHarness, holdClose: boolean) {
    const { rtc, control } = this,
      session = rtc.session,
      signal = control.signaling;
    if (!rtc.channel || !rtc.epoch) throw new Error('Channel is not open');
    rtc.recordMessages = false;
    const storage = (this.storage ??= new OpfsClient());
    const root = await navigator.storage.getDirectory();
    const directory = (this.batchDestination = await root.getDirectoryHandle(
      'integration-batch-destination',
      { create: true }
    ));
    const owner = control.actorId === session.ownerId;
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'batch-source';
    input.multiple = true;
    document.body.append(input);
    this.batchSession = createBatchTransferSession({
      channel: rtc.channel,
      epoch: rtc.epoch,
      storage,
      maxMessageBytes: rtc.controller.peerConnection?.sctp?.maxMessageSize ?? 0,
      identity: {
        sessionId: session.sessionId,
        localActorId: control.actorId,
        remoteActorId: owner ? session.guestId! : session.ownerId,
        role: owner ? 'owner' : 'guest'
      },
      canAuthorize: () => signal.canSignal,
      authorizeFile: id => signal.authorizeFileOffer(session.sessionId, id),
      authorizeBatch: id => signal.authorizeBatchOffer(session.sessionId, id),
      canChooseDirectory: () => true,
      chooseDirectory: async () =>
        holdClose
          ? holdFirstClose(directory, release => {
              this.releaseClose = release;
            })
          : directory
    });
    const { batch, engine } = this.batchSession;
    signal.on('BatchOfferAuthorized', permit => batch.onPermit(permit));
    signal.on('FileOfferAuthorized', permit => engine.onPermit(permit));
    signal.on('ConnectionState', () => batch.handleAuthorityChange());
  },
  offerBatch(this: BatchHarness) {
    return this.batchSession!.batch.offer([
      ...(document.getElementById('batch-source') as HTMLInputElement).files!
    ]);
  },
  acceptBatch(this: BatchHarness) {
    return this.batchSession!.batch.accept();
  },
  batchSnapshot(this: BatchHarness) {
    return this.batchSession!.batch.snapshot;
  },
  batchCloseHeld(this: BatchHarness) {
    return !!this.releaseClose;
  },
  releaseBatchClose(this: BatchHarness) {
    this.releaseClose?.();
    this.releaseClose = undefined;
  },
  async downloadBatchFile(this: BatchHarness, name: string) {
    const file = await (await this.batchDestination!.getFileHandle(name)).getFile();
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.addEventListener('pagehide', () => URL.revokeObjectURL(url), { once: true });
  }
};
