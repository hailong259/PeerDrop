import { describe, it, expect } from 'vitest';
import { TextTransferController } from './text-controller';
import type { TextMessage } from './text-protocol';

describe('TextTransferController', () => {
  const epoch = '11111111-1111-4111-8111-111111111111';

  it('sendText_slices_and_dispatches_offer_and_chunks', async () => {
    const sent: TextMessage[] = [];
    const controller = new TextTransferController({
      epoch,
      send: msg => sent.push(msg),
      onTextReceived: () => {}
    });

    const promise = controller.sendText('hello world');
    const offerMsg = sent[0]!;
    expect(offerMsg).toMatchObject({ type: 'TEXT_OFFER', totalChars: 11, totalParts: 1 });
    expect(sent[1]).toMatchObject({ type: 'TEXT_CHUNK', partIndex: 0, payload: 'hello world' });

    controller.handleMessage({ type: 'TEXT_ACK', epoch, textId: offerMsg.textId, success: true });
    await expect(promise).resolves.toBe(offerMsg.textId);
  });

  it('receive_assembles_chunks_in_order_and_dispatches_ack', () => {
    const received: string[] = [];
    const sent: TextMessage[] = [];
    const controller = new TextTransferController({
      epoch,
      send: msg => sent.push(msg),
      onTextReceived: text => received.push(text)
    });

    const textId = '22222222-2222-4222-8222-222222222222';
    controller.handleMessage({
      type: 'TEXT_OFFER',
      epoch,
      textId,
      totalChars: 10,
      totalParts: 2,
      timestamp: 1
    });
    controller.handleMessage({ type: 'TEXT_CHUNK', epoch, textId, partIndex: 1, payload: 'world' });
    controller.handleMessage({ type: 'TEXT_CHUNK', epoch, textId, partIndex: 0, payload: 'hello' });

    expect(received).toEqual(['helloworld']);
    expect(sent).toContainEqual({ type: 'TEXT_ACK', epoch, textId, success: true });
  });
});
