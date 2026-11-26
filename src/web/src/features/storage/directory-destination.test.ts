import { afterEach, expect, it, vi } from 'vitest';
import { chooseReceiveDirectory, directoryDestination } from './directory-destination';

afterEach(() => vi.unstubAllGlobals());

it('directory_write_permission_required', async () => {
  const directory = { kind: 'directory', queryPermission: vi.fn(async () => 'denied') };
  const picker = vi.fn(async () => directory);
  vi.stubGlobal('showDirectoryPicker', picker);
  await expect(chooseReceiveDirectory()).rejects.toMatchObject({ name: 'NotAllowedError' });
  expect(picker).toHaveBeenCalledWith({ mode: 'readwrite' });
});

it('directory_picker_cancellation_keeps_waiting', async () => {
  vi.stubGlobal('showDirectoryPicker', async () => {
    throw new DOMException('Cancelled', 'AbortError');
  });
  await expect(chooseReceiveDirectory()).resolves.toBeNull();
});

it('collision_suffix_preserves_extension_and_existing_bytes', async () => {
  const existing = new Map<string, Uint8Array>([
    ['Ảnh.bin', Uint8Array.of(9)],
    ['Ảnh (1).bin', Uint8Array.of(8)]
  ]);
  const getFileHandle = vi.fn(async (name: string, options?: { create?: boolean }) => {
    if (!existing.has(name) && !options?.create) throw new DOMException('Missing', 'NotFoundError');
    if (options?.create) existing.set(name, new Uint8Array());
    return { name, kind: 'file' };
  });
  const destination = directoryDestination({
    kind: 'directory',
    getFileHandle
  } as unknown as FileSystemDirectoryHandle);
  await expect(destination.chooseDestination('../../Ảnh.bin')).resolves.toMatchObject({
    name: 'Ảnh (2).bin'
  });
  expect(existing.get('Ảnh.bin')).toEqual(Uint8Array.of(9));
  expect(existing.get('Ảnh (1).bin')).toEqual(Uint8Array.of(8));
});

it('existing_directory_with_the_file_name_is_treated_as_a_collision', async () => {
  const directory = {
    getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
      if (name === 'folder.txt') throw new DOMException('Directory', 'TypeMismatchError');
      if (!options?.create) throw new DOMException('Missing', 'NotFoundError');
      return { name };
    })
  };
  await expect(
    directoryDestination(directory as unknown as FileSystemDirectoryHandle).chooseDestination(
      'folder.txt'
    )
  ).resolves.toMatchObject({ name: 'folder (1).txt' });
});
