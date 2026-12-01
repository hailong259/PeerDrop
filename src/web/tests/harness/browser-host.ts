import { SessionClient } from '../../src/features/pairing/session-client';
import { SignalingClient } from '../../src/features/pairing/signalr-client';
import type { SdpEnvelope } from '../../src/features/pairing/session-types';
import type { SessionView } from '../../src/features/pairing/session-types';
import { PeerConnectionController } from '../../src/features/connection/peer-connection';
import type { ConnectionState } from '../../src/features/connection/connection-types';
import { prepareManifest } from '../../src/features/transfer/manifest';
import { hashSource } from '../../src/features/transfer/hashing';
import { storageHost } from './storage-host';
import { transferHost } from './transfer-host';
import { exportHost } from './export-host';
import { batchTransferHost } from './batch-transfer-host';
interface RtcProbe {
  controller?: PeerConnectionController;
  channel?: RTCDataChannel;
  epoch?: string;
  state: ConnectionState;
  reason?: string;
  session: SessionView;
  recordMessages: boolean;
  received: (string | number[])[];
  events: {
    candidates: string[];
    iceErrors: number[];
    states: string[];
    nativeErrors: { operation: string; name: string }[];
    channels: unknown[];
  };
}
// Built only by Vite's test mode; integration tests call the real product modules.
const harness = {
  ready: true,
  control: undefined as
    | undefined
    | {
        api: SessionClient;
        signaling: SignalingClient;
        actorId: string;
        receivedSdp: SdpEnvelope[];
      },
  rtc: undefined as RtcProbe | undefined,
  async hashInput(id: string, abort = false) {
    const file = (document.getElementById(id) as HTMLInputElement).files?.[0];
    if (!file) throw new Error(`No file selected in input #${id}`);
    const controller = new AbortController();
    const progress: number[] = [];
    try {
      const manifest = await prepareManifest(file);
      manifest.fullFileSha256 = await hashSource(file, controller.signal, bytes => {
        progress.push(bytes);
        if (abort && bytes > 0) controller.abort();
      });
      return { manifest, progress };
    } catch (error) {
      if (abort && (error as Error).name === 'AbortError') return { aborted: true };
      throw error;
    }
  },
  async initControl() {
    if (this.control) return;
    const api = new SessionClient();
    const signaling = new SignalingClient(api);
    const receivedSdp: SdpEnvelope[] = [];
    signaling.on('SdpReceived', value => {
      receivedSdp.push(value);
      if (receivedSdp.length > 32) receivedSdp.shift();
    });
    const actor = await api.bootstrap();
    await signaling.start();
    this.control = { api, signaling, actorId: actor.actorId, receivedSdp };
  },
  async initConnection(session: SessionView) {
    if (!this.control) await this.initControl();
    const control = this.control!;
    const configuration = await control.api.connectionConfig();
    const rtc: RtcProbe = {
      state: 'idle',
      session,
      recordMessages: true,
      received: [],
      events: { candidates: [], iceErrors: [], states: [], nativeErrors: [], channels: [] }
    };
    this.rtc = rtc;
    rtc.controller = new PeerConnectionController({
      session: { ...session, actorId: control.actorId },
      signaling: control.signaling,
      iceServers: configuration.iceServers,
      createPeerConnection: configuration => {
        const pc = new RTCPeerConnection(configuration);
        pc.addEventListener('icecandidate', event => {
          if (rtc.events.candidates.length < 257)
            rtc.events.candidates.push(
              event.candidate?.type ?? (event.candidate ? 'candidate' : 'end')
            );
        });
        pc.addEventListener('icecandidateerror', event => {
          if (rtc.events.iceErrors.length < 16) rtc.events.iceErrors.push(event.errorCode);
        });
        pc.addEventListener('iceconnectionstatechange', () => {
          if (rtc.events.states.length < 64) rtc.events.states.push(pc.iceConnectionState);
        });
        const observeChannel = (channel: RTCDataChannel) => {
          rtc.events.channels.push({
            label: channel.label,
            ordered: channel.ordered,
            maxRetransmits: channel.maxRetransmits,
            maxPacketLifeTime: channel.maxPacketLifeTime
          });
        };
        const create = pc.createDataChannel.bind(pc);
        pc.createDataChannel = (label, options) => {
          const channel = create(label, options);
          observeChannel(channel);
          return channel;
        };
        pc.addEventListener('datachannel', event => observeChannel(event.channel));
        const remote = pc.setRemoteDescription.bind(pc);
        pc.setRemoteDescription = async description => {
          try {
            await remote(description);
          } catch (error) {
            rtc.events.nativeErrors.push({
              operation: 'setRemoteDescription',
              name: (error as Error).name
            });
            throw error;
          }
        };
        const candidate = pc.addIceCandidate.bind(pc);
        pc.addIceCandidate = async value => {
          try {
            await candidate(value);
          } catch (error) {
            rtc.events.nativeErrors.push({
              operation: 'addIceCandidate',
              name: (error as Error).name
            });
            throw error;
          }
        };
        return pc;
      },
      onState: (state, reason) => {
        rtc.state = state;
        rtc.reason = reason;
      },
      onChannel: (channel, epoch) => {
        rtc.channel = channel;
        rtc.epoch = epoch;
        channel.onmessage = event => {
          if (!rtc.recordMessages) return;
          rtc.received.push(
            typeof event.data === 'string' ? event.data : Array.from(new Uint8Array(event.data))
          );
          if (rtc.received.length > 32) rtc.received.shift();
        };
      }
    });
    await rtc.controller.connect();
  },
  async connectionInfo() {
    const pc = this.rtc?.controller?.peerConnection;
    if (!pc) return null;
    const stats: Record<string, unknown>[] = [];
    let statsError: string | undefined;
    try {
      const report = await pc.getStats();
      report.forEach(value => stats.push(value as unknown as Record<string, unknown>));
    } catch (error) {
      statsError = (error as Error).name;
    }
    const selected = stats.find(
      value => value.type === 'transport' && value.selectedCandidatePairId
    )?.selectedCandidatePairId;
    const pair =
      stats.find(value => value.id === selected) ??
      stats.find(
        value => value.type === 'candidate-pair' && value.state === 'succeeded' && value.nominated
      );
    const local = stats.find(value => value.id === pair?.localCandidateId);
    const remote = stats.find(value => value.id === pair?.remoteCandidateId);
    return {
      epoch: this.rtc?.epoch,
      state: this.rtc?.state,
      reason: this.rtc?.reason,
      events: this.rtc?.events,
      statsError,
      pcState: pc.connectionState,
      iceState: pc.iceConnectionState,
      gathering: pc.iceGatheringState,
      signalingState: pc.signalingState,
      localCandidateLines: pc.localDescription?.sdp.match(/^a=candidate:/gm)?.length ?? 0,
      remoteCandidateLines: pc.remoteDescription?.sdp.match(/^a=candidate:/gm)?.length ?? 0,
      receivedSdpTypes: this.control?.receivedSdp.map(value => value.type),
      localType: local?.candidateType ?? null,
      remoteType: remote?.candidateType ?? null,
      configuration: pc.getConfiguration(),
      ordered: this.rtc?.channel?.ordered,
      reliable:
        this.rtc?.channel?.maxRetransmits === null && this.rtc?.channel?.maxPacketLifeTime === null
    };
  },
  async holdLock(name: string) {
    const url = URL.createObjectURL(
      new Blob(
        [
          `self.onmessage=async(event)=>{try{const root=await navigator.storage.getDirectory();const file=await root.getFileHandle(event.data,{create:true});self.lease=await file.createSyncAccessHandle();self.postMessage({ok:true});}catch(error){self.postMessage({error:error.name});}}`
        ],
        { type: 'text/javascript' }
      )
    );
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = event => (event.data.ok ? resolve() : reject(new Error(event.data.error)));
      worker.onerror = reject;
      worker.postMessage(name);
    });
  }
};
Object.assign(window, {
  peerDropHarness: Object.assign(harness, storageHost, transferHost, exportHost, batchTransferHost)
});
