import {describe, it, expect} from 'vitest';
import {computeFastFingerprint} from '../../src/features/transfer/fingerprint';

describe('Fast Fingerprint', () => {
  it('computes consistent fingerprint for empty blob', async () => {
    const blob = new Blob([]);
    const fp1 = await computeFastFingerprint(blob, 'test.bin', 0, 1000);
    const fp2 = await computeFastFingerprint(blob, 'test.bin', 0, 1000);
    expect(fp1).toHaveLength(64);
    expect(fp1).toBe(fp2);
  });

  it('computes fingerprint for small file <= 2MB by reading whole file', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const blob = new Blob([bytes]);
    const fp = await computeFastFingerprint(blob, 'small.bin', bytes.length, 12345);
    expect(fp).toHaveLength(64);

    // Any change in metadata changes fingerprint
    const fpChangedName = await computeFastFingerprint(blob, 'other.bin', bytes.length, 12345);
    expect(fp).not.toBe(fpChangedName);

    const fpChangedTime = await computeFastFingerprint(blob, 'small.bin', bytes.length, 99999);
    expect(fp).not.toBe(fpChangedTime);

    const fpChangedSize = await computeFastFingerprint(blob, 'small.bin', bytes.length + 1, 12345);
    expect(fp).not.toBe(fpChangedSize);
  });

  it('handles boundary sizes around 2MB correctly', async () => {
    const twoMb = 2 * 1048576;
    const boundaryBlob = new Blob([new Uint8Array(10)]);
    const fp2Mb = await computeFastFingerprint(boundaryBlob, 'boundary.bin', twoMb, 1000);
    expect(fp2Mb).toHaveLength(64);

    const fp2MbPlusOne = await computeFastFingerprint(boundaryBlob, 'boundary.bin', twoMb + 1, 1000);
    expect(fp2MbPlusOne).toHaveLength(64);
    expect(fp2Mb).not.toBe(fp2MbPlusOne);
  });

  it('computes fingerprint for file > 2MB using head and tail slices', async () => {
    const size = 3 * 1024 * 1024; // 3MB
    const buffer = new Uint8Array(size);
    buffer[0] = 0xAA;
    buffer[size - 1] = 0xBB;
    const blob = new Blob([buffer]);

    const fp = await computeFastFingerprint(blob, 'large.bin', size, 1000);
    expect(fp).toHaveLength(64);

    // Modify head byte -> fingerprint must change
    const bufferHeadChanged = new Uint8Array(buffer);
    bufferHeadChanged[0] = 0xCC;
    const fpHead = await computeFastFingerprint(new Blob([bufferHeadChanged]), 'large.bin', size, 1000);
    expect(fp).not.toBe(fpHead);

    // Modify tail byte -> fingerprint must change
    const bufferTailChanged = new Uint8Array(buffer);
    bufferTailChanged[size - 1] = 0xDD;
    const fpTail = await computeFastFingerprint(new Blob([bufferTailChanged]), 'large.bin', size, 1000);
    expect(fp).not.toBe(fpTail);

    // Latency benchmark: must complete in under 50ms in test environment
    const start = performance.now();
    await computeFastFingerprint(blob, 'large.bin', size, 1000);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
