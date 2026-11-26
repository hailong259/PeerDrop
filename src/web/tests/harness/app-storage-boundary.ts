import { OpfsClient } from '../../src/features/storage/opfs-client';
export function createApplicationStorage() {
  const faults = Reflect.get(window, '__PEERDROP_TEST_FAULTS__') as
    { stallStorage?: boolean; stallAfterBytes?: number } | undefined;
  if (!faults?.stallStorage) return new OpfsClient();
  return new OpfsClient(() => {
    const worker = new Worker(new URL('./storage-fault-worker.ts', import.meta.url), {
      type: 'module'
    });
    worker.postMessage({ testPauseAt: 'flush', testPauseFromOffset: faults.stallAfterBytes ?? 0 });
    Reflect.set(window, '__PEERDROP_TEST_STORAGE_RELEASE__', () =>
      worker.postMessage({ testRelease: true })
    );
    return worker;
  });
}
