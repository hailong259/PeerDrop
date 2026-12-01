import type { ControlMessage } from './protocol-types';
import { BLOCK_BYTES } from './protocol-validation';
import { waitForChange } from './send';

interface ProtocolHandshakeOptions {
  epoch: string;
  initialMaxMessage: number;
  channel: RTCDataChannel;
  changes: EventTarget;
  sendControl: (message: ControlMessage) => void;
  onActiveReady: () => void;
  onProtocolUnsupported: () => void;
  onNotifyUnavailable?: (code: string) => void;
}

/**
 * Manages v2 HELLO / ACCEPT_PROTOCOL capability negotiation and handshake timeouts.
 */
export class ProtocolHandshake {
  protocolReady = false;
  peerHelloAccepted = false;
  protocolUnavailable = false;
  maxMessage: number;

  private protocolTimer?: ReturnType<typeof setTimeout>;
  private protocolRetry?: ReturnType<typeof setInterval>;

  constructor(private readonly options: ProtocolHandshakeOptions) {
    this.maxMessage = options.initialMaxMessage;
  }

  get canCommunicate() {
    return this.protocolReady || this.peerHelloAccepted;
  }

  start() {
    this.protocolTimer = setTimeout(() => {
      if (!this.protocolReady) this.reject();
    }, 5000);
    this.protocolRetry = setInterval(() => {
      if (
        this.protocolReady ||
        this.protocolUnavailable ||
        this.options.channel.readyState !== 'open'
      )
        return;
      try {
        this.sendHello();
      } catch {
        this.reject();
      }
    }, 300);
    this.sendHello();
  }

  clearTimers() {
    if (this.protocolTimer !== undefined) {
      clearTimeout(this.protocolTimer);
      this.protocolTimer = undefined;
    }
    if (this.protocolRetry !== undefined) {
      clearInterval(this.protocolRetry);
      this.protocolRetry = undefined;
    }
  }

  async waitForReady(signal: AbortSignal) {
    await waitForChange(
      () => this.protocolReady || this.protocolUnavailable,
      this.options.changes,
      signal
    );
    if (this.protocolUnavailable) throw new Error('PROTOCOL_UNSUPPORTED');
  }

  handleMessage(message: Extract<ControlMessage, { type: 'HELLO' | 'ACCEPT_PROTOCOL' }>) {
    if (message.protocolVersion !== 2) {
      this.reject();
      return;
    }
    if (!this.protocolReady) {
      this.maxMessage = Math.min(this.maxMessage, message.maxMessageBytes);
    }
    if (message.type === 'HELLO') {
      this.options.sendControl({
        type: 'ACCEPT_PROTOCOL',
        epoch: this.options.epoch,
        protocolVersion: 2,
        maxMessageBytes: this.maxMessage,
        integrityBlockSize: BLOCK_BYTES
      });
      this.peerHelloAccepted = true;
      this.options.onActiveReady();
      return;
    }
    this.protocolReady = true;
    this.clearTimers();
    this.options.onActiveReady();
    this.options.changes.dispatchEvent(new Event('change'));
  }

  handleChannelClosed() {
    if (!this.protocolReady && !this.protocolUnavailable) {
      this.protocolUnavailable = true;
      this.clearTimers();
      this.options.onNotifyUnavailable?.('PROTOCOL_UNSUPPORTED');
    }
  }

  reject() {
    if (this.protocolUnavailable) return;
    this.clearTimers();
    this.protocolUnavailable = true;
    this.options.changes.dispatchEvent(new Event('change'));
    this.options.onNotifyUnavailable?.('PROTOCOL_UNSUPPORTED');
    this.options.onProtocolUnsupported();
  }

  private sendHello() {
    this.options.sendControl({
      type: 'HELLO',
      epoch: this.options.epoch,
      protocolVersion: 2,
      maxMessageBytes: this.maxMessage,
      integrityBlockSize: BLOCK_BYTES
    });
  }
}
