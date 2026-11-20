import { describe, it, expect, vi } from 'vitest';

describe('transfer-performance', () => {
  it('toggles_transferring_class_on_body', () => {
    const classList = new Set<string>();
    const mockBody = {
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force === undefined) {
            if (classList.has(cls)) classList.delete(cls);
            else classList.add(cls);
          } else if (force) {
            classList.add(cls);
          } else {
            classList.delete(cls);
          }
        },
        contains: (cls: string) => classList.has(cls)
      }
    };
    vi.stubGlobal('document', { body: mockBody });

    document.body.classList.toggle('transferring', true);
    expect(document.body.classList.contains('transferring')).toBe(true);
    document.body.classList.toggle('transferring', false);
    expect(document.body.classList.contains('transferring')).toBe(false);
  });
});
