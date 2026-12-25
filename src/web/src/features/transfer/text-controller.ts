import { sliceTextSafely, type TextMessage } from './text-protocol';

export interface TextTransferDependencies {
  epoch: string;
  send: (message: TextMessage) => void;
  onTextReceived: (text: string) => void;
  waitForCapacity?: () => Promise<void>;
  maxChunkBytes?: number;
}

interface IncomingText {
  totalParts: number;
  totalChars: number;
  parts: Map<number, string>;
  createdAt: number;
}

export class TextTransferController {
  private readonly epoch: string;
  private readonly sendMsg: (message: TextMessage) => void;
  private readonly onTextReceived: (text: string) => void;
  private readonly waitForCapacity?: () => Promise<void>;
  private readonly maxChunkBytes?: number;
  private readonly incoming = new Map<string, IncomingText>();
  private readonly pendingSends = new Map<
    string,
    { resolve: (textId: string) => void; reject: (err: Error) => void }
  >();

  constructor(deps: TextTransferDependencies) {
    this.epoch = deps.epoch;
    this.sendMsg = deps.send;
    this.onTextReceived = deps.onTextReceived;
    this.waitForCapacity = deps.waitForCapacity;
    this.maxChunkBytes = deps.maxChunkBytes;
  }

  async sendText(text: string): Promise<string> {
    const parts = sliceTextSafely(text, undefined, this.maxChunkBytes);
    const textId = crypto.randomUUID();
    const timestamp = Date.now();

    const offer: TextMessage = {
      type: 'TEXT_OFFER',
      epoch: this.epoch,
      textId,
      totalChars: text.length,
      totalParts: parts.length,
      timestamp
    };
    if (this.waitForCapacity) await this.waitForCapacity();
    this.sendMsg(offer);

    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const payload = parts[partIndex];
      if (payload === undefined) continue;
      if (this.waitForCapacity) await this.waitForCapacity();
      const chunk: TextMessage = {
        type: 'TEXT_CHUNK',
        epoch: this.epoch,
        textId,
        partIndex,
        payload
      };
      this.sendMsg(chunk);
    }

    return new Promise<string>((resolve, reject) => {
      this.pendingSends.set(textId, { resolve, reject });
      setTimeout(() => {
        if (this.pendingSends.has(textId)) {
          this.pendingSends.delete(textId);
          reject(new Error('TEXT_ACK_TIMEOUT'));
        }
      }, 30000);
    });
  }

  handleMessage(message: TextMessage): void {
    if (message.epoch !== this.epoch) return;

    this.cleanupExpired();

    switch (message.type) {
      case 'TEXT_OFFER': {
        const item = this.incoming.get(message.textId) ?? {
          totalParts: message.totalParts,
          totalChars: message.totalChars,
          parts: new Map<number, string>(),
          createdAt: Date.now()
        };
        item.totalParts = message.totalParts;
        item.totalChars = message.totalChars;
        this.incoming.set(message.textId, item);
        this.checkComplete(message.textId);
        break;
      }
      case 'TEXT_CHUNK': {
        const item = this.incoming.get(message.textId) ?? {
          totalParts: -1,
          totalChars: -1,
          parts: new Map<number, string>(),
          createdAt: Date.now()
        };
        item.parts.set(message.partIndex, message.payload);
        this.incoming.set(message.textId, item);
        this.checkComplete(message.textId);
        break;
      }
      case 'TEXT_ACK': {
        const pending = this.pendingSends.get(message.textId);
        if (pending) {
          this.pendingSends.delete(message.textId);
          if (message.success) {
            pending.resolve(message.textId);
          } else {
            pending.reject(new Error('TEXT_REJECTED'));
          }
        }
        break;
      }
    }
  }

  private checkComplete(textId: string): void {
    const item = this.incoming.get(textId);
    if (!item || item.totalParts <= 0) return;
    if (item.parts.size === item.totalParts) {
      const assembled: string[] = [];
      for (let i = 0; i < item.totalParts; i++) {
        assembled.push(item.parts.get(i) ?? '');
      }
      const fullText = assembled.join('');
      this.incoming.delete(textId);

      this.sendMsg({
        type: 'TEXT_ACK',
        epoch: this.epoch,
        textId,
        success: true
      });

      this.onTextReceived(fullText);
    }
  }

  private cleanupExpired(): void {
    const now = Date.now();
    for (const [id, item] of this.incoming) {
      if (now - item.createdAt > 60000) {
        this.incoming.delete(id);
      }
    }
  }
}
