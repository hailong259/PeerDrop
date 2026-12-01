import {
  createTransferController,
  type TransferController
} from '../../src/features/transfer/transfer-controller';
import { OpfsClient } from '../../src/features/storage/opfs-client';
import {
  detectStorageCapabilities,
  requireStorageCapabilities
} from '../../src/features/storage/capabilities';
import type { SessionView } from '../../src/features/pairing/session-types';
import type { FileManifest, TransferProgress } from '../../src/features/transfer/protocol-types';
import type { SignalingClient } from '../../src/features/pairing/signalr-client';
interface TransferProbe {
  controller?: TransferController;
  offer?: FileManifest;
  progress?: TransferProgress;
  storagePaused: boolean;
  worker?: Worker;
}
interface TransferHarness {
  rtc: {
    channel?: RTCDataChannel;
    epoch?: string;
    session: SessionView;
    recordMessages: boolean;
    controller: { peerConnection?: RTCPeerConnection };
  };
  control: { actorId: string; signaling: SignalingClient };
  storage?: OpfsClient;
  transfer?: TransferProbe;
}
interface Options {
  stallStorage?: boolean;
  corruptFrame?: boolean;
  staleEpochFrame?: boolean;
}
export const transferHost = {
  transfer: undefined as TransferProbe | undefined,
  async initTransfer(this: TransferHarness, options: Options = {}) {
    const capabilities = await detectStorageCapabilities();
    requireStorageCapabilities(capabilities);
    const { rtc, control } = this;
    if (!rtc.channel || !rtc.epoch) throw new Error('Channel is not open');
    rtc.recordMessages = false;
    const probe: TransferProbe = { storagePaused: false };
    this.transfer = probe;
    if (options.stallStorage) {
      probe.worker = new Worker(new URL('./storage-fault-worker.ts', import.meta.url), {
        type: 'module'
      });
      probe.worker.addEventListener('message', event => {
        if (event.data.testBoundary === 'flush') probe.storagePaused = true;
      });
      probe.worker.postMessage({ testPauseAt: 'flush' });
      this.storage = new OpfsClient(() => probe.worker!);
    } else this.storage ??= new OpfsClient();
    if (options.corruptFrame || options.staleEpochFrame) {
      const send = rtc.channel.send.bind(rtc.channel);
      let injected = false;
      rtc.channel.send = ((data: string | ArrayBuffer) => {
        if (!injected && data instanceof ArrayBuffer) {
          injected = true;
          const fault = data.slice(0);
          if (options.corruptFrame) {
            const view = new Uint8Array(fault);
            view[64] = (view[64] ?? 0) ^ 1;
            send(fault);
            return;
          }
          const view = new Uint8Array(fault);
          view[24] = (view[24] ?? 0) ^ 1;
          send(fault);
        }
        send(data as string);
      }) as RTCDataChannel['send'];
    }
    const session = rtc.session;
    probe.controller = createTransferController({
      channel: rtc.channel,
      epoch: rtc.epoch,
      storage: this.storage,
      maxMessageBytes: rtc.controller.peerConnection?.sctp?.maxMessageSize ?? 0,
      authorization: {
        sessionId: session.sessionId,
        localActorId: control.actorId,
        remoteActorId: control.actorId === session.ownerId ? session.guestId! : session.ownerId
      },
      authorizeOffer: id => {
        if (!control.signaling.canSignal) throw new Error('CONTROL_UNAVAILABLE');
        return control.signaling.authorizeFileOffer(session.sessionId, id);
      },
      onOffer: manifest => {
        probe.offer = manifest;
      },
      onProgress: snapshot => {
        probe.progress = snapshot;
      }
    });
    control.signaling.on('FileOfferAuthorized', permit => probe.controller!.onPermit(permit));
    return capabilities;
  },
  async offerInput(this: TransferHarness, input: string) {
    const file = (document.getElementById(input) as HTMLInputElement).files?.[0];
    if (!file) throw new Error(`No file selected in input #${input}`);
    await this.transfer!.controller!.offer(file);
  },
  acceptTransfer(this: TransferHarness) {
    return this.transfer!.controller!.accept(this.transfer!.offer!.transferId);
  },
  releaseStorage(this: TransferHarness) {
    this.transfer!.worker!.postMessage({ testRelease: true });
  }
};
