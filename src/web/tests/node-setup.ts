import { beforeAll } from 'vitest';
import { ensureLocale } from '../src/i18n';

beforeAll(async () => {
  await ensureLocale('vi');
});
