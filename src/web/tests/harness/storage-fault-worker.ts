import { startStorageWorker } from '../../src/features/storage/storage-worker-runtime';
import { browserStorageIo } from '../../src/features/storage/opfs-io';
import type { StorageBoundary } from '../../src/features/storage/storage-types';
let pauseAt: StorageBoundary | undefined,
  quotaAt = Infinity,
  pauseFromOffset = 0,
  lastWriteOffset = -1,
  releaseGate: (() => void) | undefined;
self.addEventListener('message', event => {
  if (event.data.testPauseAt) pauseAt = event.data.testPauseAt;
  if (typeof event.data.testPauseFromOffset === 'number')
    pauseFromOffset = event.data.testPauseFromOffset;
  if (typeof event.data.testQuotaAt === 'number') quotaAt = event.data.testQuotaAt;
  if (event.data.testRelease) {
    pauseAt = undefined;
    releaseGate?.();
  }
});
const io = browserStorageIo();
startStorageWorker(
  self,
  async phase => {
    if (phase === pauseAt && lastWriteOffset >= pauseFromOffset) {
      pauseAt = undefined;
      self.postMessage({ testBoundary: phase });
      await new Promise<void>(resolve => (releaseGate = resolve));
      releaseGate = undefined;
    }
  },
  {
    ...io,
    async open(id, locator, create) {
      const file = await io.open(id, locator, create);
      return {
        ...file,
        write: (bytes, offset) => {
          lastWriteOffset = offset;
          if (offset >= quotaAt)
            throw new DOMException('Injected storage failure', 'QuotaExceededError');
          return file.write(bytes, offset);
        }
      };
    }
  }
);
