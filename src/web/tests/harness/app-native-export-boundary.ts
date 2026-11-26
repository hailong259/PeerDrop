import {
  sandboxNativePort,
  downloadSandboxArtifact,
  releaseSandboxArtifact,
  type SandboxMode
} from './native-export-port';
export function applicationNativeExport() {
  const mode = (
    Reflect.get(window, '__PEERDROP_TEST_FAULTS__') as
      { nativeExportMode?: SandboxMode | 'download' } | undefined
  )?.nativeExportMode;
  if (!mode) return undefined;
  Reflect.set(window, '__PEERDROP_TEST_EXPORT_COLLECT__', downloadSandboxArtifact);
  Reflect.set(window, '__PEERDROP_TEST_EXPORT_RELEASE__', releaseSandboxArtifact);
  return mode === 'download' ? null : sandboxNativePort(mode);
}
