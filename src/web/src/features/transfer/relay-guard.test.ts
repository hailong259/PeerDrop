import { describe, it, expect } from 'vitest';
import { fixture, file } from '../../../tests/unit/transfer-fixture';

describe('Relay Quota Guard', () => {
  it('throws_RELAY_LIMIT_EXCEEDED_when_route_is_turn_and_file_exceeds_300MB', async () => {
    const f = fixture();
    (f.sender as unknown as { deps: { getRoute?: () => string } }).deps.getRoute = () => 'TURN';
    const largeFile = file(314_572_801); // 300MB + 1 byte
    await expect(f.sender.offer(largeFile)).rejects.toThrow('RELAY_LIMIT_EXCEEDED');
  });
});
