import { describe, it, expect, vi } from 'vitest';
import { BatchController } from './batch-controller';

describe('mobile-batch-export', () => {
  it('accepts_batch_without_directory_picker_when_mobile_fallback_enabled', async () => {
    const controller = new BatchController({
      epoch: '11111111-1111-4111-8111-111111111111',
      identity: { role: 'guest', localActorId: 'a', remoteActorId: 'b', sessionId: 's' },
      send: vi.fn(),
      maxMessageBytes: () => 16384,
      waitForProtocol: vi.fn(),
      canAuthorize: () => true,
      authorizeBatchOffer: vi.fn(),
      canChooseDirectory: () => false,
      allowMobileFallback: true,
      chooseDirectory: vi.fn().mockResolvedValue(null)
    });

    const batchId = '22222222-2222-4222-8222-222222222222';
    const permitId = '33333333-3333-4333-8333-333333333333';
    controller.onPermit({
      permitId,
      batchId,
      sessionId: 's',
      senderId: 'b',
      receiverId: 'a',
      expiresAt: new Date(Date.now() + 10000).toISOString()
    });

    controller.onControl({
      type: 'BATCH_OFFER',
      epoch: '11111111-1111-4111-8111-111111111111',
      batchId,
      permitId,
      entries: [{ transferId: '44444444-4444-4444-8444-444444444444', name: 'img.jpg', size: 1000 }]
    });

    await expect(controller.accept()).resolves.not.toThrow();
    expect(controller.snapshot?.stage).toBe('transferring');
  });
});
