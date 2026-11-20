import { describe, it, expect } from 'vitest';
import { filterZeroByteCloudFiles } from './file-preflight';

describe('file-preflight', () => {
  it('isolates_zero_byte_cloud_files', () => {
    const f1 = new File(['hello'], 'real.txt');
    const f2 = new File([], 'icloud_stub.jpg');
    const result = filterZeroByteCloudFiles([f1, f2]);
    expect(result.valid).toEqual([f1]);
    expect(result.zeroByteFiles).toEqual([f2]);
  });
});
