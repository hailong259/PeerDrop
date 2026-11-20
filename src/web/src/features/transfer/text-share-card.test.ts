import { describe, it, expect, vi } from 'vitest';
import { copyToClipboard } from './TextShareCard';

describe('TextShareCard clipboard helper', () => {
  it('copyToClipboard_uses_navigator_clipboard_when_available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const result = await copyToClipboard('test copy');
    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('test copy');
  });
});
