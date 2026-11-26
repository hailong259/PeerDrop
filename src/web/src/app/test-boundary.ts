import { OpfsClient } from '../features/storage/opfs-client';

export interface TestFaults {
  dropCandidates?: boolean;
}

export function getTestFaults(): TestFaults | undefined {
  return import.meta.env.MODE === 'test'
    ? (Reflect.get(window, '__PEERDROP_TEST_FAULTS__') as TestFaults | undefined)
    : undefined;
}

export async function createApplicationStorageClient(): Promise<OpfsClient> {
  if (import.meta.env.MODE === 'test') {
    const boundary = await import('../../tests/harness/app-storage-boundary');
    return boundary.createApplicationStorage();
  }
  return new OpfsClient();
}

export function mapTransferErrorCode(error: unknown, fallback: string): string {
  if ((error as { name?: string } | null)?.name === 'NotAllowedError') {
    return 'DIRECTORY_PERMISSION_DENIED';
  }
  return error instanceof Error && error.message ? error.message : fallback;
}
