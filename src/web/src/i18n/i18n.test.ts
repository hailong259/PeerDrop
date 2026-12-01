import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  ensureLocale,
  formatMessage,
  getDictionary,
  getLocale,
  LOCALE_STORAGE_KEY,
  pluralFileUnit,
  setLocale,
  subscribeLocale
} from './index';
import { en } from './locales/en';
import { vi as viDict } from './locales/vi';

function collectLeafEntries(obj: unknown, prefix = ''): Map<string, string> {
  const result = new Map<string, string>();
  if (typeof obj === 'string') {
    result.set(prefix, obj);
    return result;
  }
  if (obj && typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj)) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      for (const [leafKey, leafVal] of collectLeafEntries(value, nextPrefix)) {
        result.set(leafKey, leafVal);
      }
    }
  }
  return result;
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1] ?? '').sort();
}

describe('i18n', () => {
  afterEach(() => {
    setLocale(DEFAULT_LOCALE);
    vi.unstubAllGlobals();
  });

  it('defaults to English and persists locale switches', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value)
    });

    expect(getLocale()).toBe('en');
    const listener = vi.fn();
    const unsubscribe = subscribeLocale(listener);

    setLocale('vi');
    expect(getLocale()).toBe('vi');
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('vi');
    expect(listener).toHaveBeenCalledWith('vi');
    expect(getDictionary().common.understood).toBe('Đã hiểu');

    unsubscribe();
    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(getDictionary().common.understood).toBe('Got it');
  });

  it('maintains 100% key and placeholder parity between en and vi locales', () => {
    const enLeaves = collectLeafEntries(en);
    const viLeaves = collectLeafEntries(viDict);

    expect([...enLeaves.keys()].sort()).toEqual([...viLeaves.keys()].sort());

    for (const [key, enValue] of enLeaves) {
      const viValue = viLeaves.get(key);
      expect(viValue, `Missing value for ${key}`).toBeTypeOf('string');
      expect(viValue!.trim().length, `Empty vi string for ${key}`).toBeGreaterThan(0);
      expect(enValue.trim().length, `Empty en string for ${key}`).toBeGreaterThan(0);
      expect(extractPlaceholders(viValue!), `Placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enValue)
      );
    }
  });

  it('interpolates format placeholders cleanly', () => {
    expect(formatMessage('Hello {name}, {count} items', { name: 'Peer', count: 3 })).toBe(
      'Hello Peer, 3 items'
    );
    expect(formatMessage('Keep {missing}')).toBe('Keep {missing}');
  });

  it('pluralizes file units with Intl.PluralRules and resolves ensureLocale cleanly', async () => {
    expect(pluralFileUnit('en', 0)).toBe('files');
    expect(pluralFileUnit('en', 1)).toBe('file');
    expect(pluralFileUnit('en', 2)).toBe('files');
    expect(pluralFileUnit('vi', 2)).toBe('file');
    expect((await ensureLocale('vi')).common.understood).toBe('Đã hiểu');
  });
});
