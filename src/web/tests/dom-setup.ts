import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll } from 'vitest';
import { ensureLocale } from '../src/i18n';

beforeAll(async () => {
  await ensureLocale('vi');
});

afterEach(() => {
  cleanup();
});
