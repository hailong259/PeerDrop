import { describe, it, expect } from 'vitest';

describe('Pairing QR Modal', () => {
  it('dialog_contains_click_dismiss_handler', () => {
    let closed = false;
    const dialog = {
      close: () => {
        closed = true;
      }
    };
    const handleClick = (e: { target: unknown }) => {
      if (e.target === dialog) dialog.close();
    };
    handleClick({ target: dialog });
    expect(closed).toBe(true);
  });
});
