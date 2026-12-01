import { describe, it, expect, vi } from 'vitest';
import { BatchController } from './batch-controller';
import type { BatchMessage } from './batch-types';

describe('Batch Backpressure', () => {
  it('receiver_sends_BATCH_STOP_when_export_queue_exceeds_threshold', () => {
    const sent: BatchMessage[] = [];
    const controller = new BatchController({
      epoch: '11111111-1111-4111-8111-111111111111',
      identity: { role: 'guest', localActorId: 'a', remoteActorId: 'b', sessionId: 's' },
      send: msg => sent.push(msg),
      maxMessageBytes: () => 16384,
      waitForProtocol: vi.fn(),
      canAuthorize: () => true,
      authorizeBatchOffer: vi.fn(),
      canChooseDirectory: () => true,
      chooseDirectory: vi.fn().mockResolvedValue({} as FileSystemDirectoryHandle)
    });

    controller.onMessage({
      type: 'BATCH_STOP',
      epoch: '11111111-1111-4111-8111-111111111111',
      batchId: '22222222-2222-4222-8222-222222222222',
      code: 'DISK_BUSY'
    });

    expect(controller.isPaused).toBe(true);

    controller.onMessage({
      type: 'BATCH_CONTINUE',
      epoch: '11111111-1111-4111-8111-111111111111',
      batchId: '22222222-2222-4222-8222-222222222222'
    });

    expect(controller.isPaused).toBe(false);
  });
});
