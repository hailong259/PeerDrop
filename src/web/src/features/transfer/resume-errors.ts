import { formatMessage, getDictionary, getLocale, type Locale } from '../../i18n';
import { formatBytes } from './progress';

export interface ErrorContext {
  wrongFileName?: string;
  expectedName?: string;
  expectedSize?: number;
}

export function clampedResumePercent(offset: number, total: number): number {
  if (!Number.isFinite(offset) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  const safeOffset = Math.max(0, offset);
  return Math.max(0, Math.min(99, Math.round((safeOffset / total) * 100)));
}

export function formatFriendlyError(
  code: string,
  ctx?: ErrorContext,
  locale: Locale = getLocale()
): string {
  const dict = getDictionary(locale).errors;
  if (code === 'SOURCE_MISMATCH') {
    if (ctx?.wrongFileName && ctx?.expectedName && ctx.expectedSize !== undefined) {
      const formattedSize = formatBytes(ctx.expectedSize, locale);
      if (ctx.wrongFileName === ctx.expectedName) {
        return formatMessage(dict.sourceMismatchSameName, {
          wrongFileName: ctx.wrongFileName,
          expectedName: ctx.expectedName,
          expectedSize: formattedSize
        });
      }
      return formatMessage(dict.sourceMismatchDifferentName, {
        wrongFileName: ctx.wrongFileName,
        expectedName: ctx.expectedName,
        expectedSize: formattedSize
      });
    }
    if (ctx?.expectedName && ctx.expectedSize !== undefined) {
      return formatMessage(dict.sourceMismatchExpectedOnly, {
        expectedName: ctx.expectedName,
        expectedSize: formatBytes(ctx.expectedSize, locale)
      });
    }
    return dict.sourceMismatchGeneric;
  }

  return (Object.hasOwn(dict.codes, code) ? dict.codes[code] : undefined) ?? dict.defaultMessage;
}
