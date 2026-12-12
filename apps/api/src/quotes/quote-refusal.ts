import { boundedText } from '../tracking-poll/ghn-tracking-answer';
import { sanitizeErrorMessage } from '@shipde/config';

/** Preserve the carrier's words only when they are safe to return in the shop response. */
export function quoteRefusalMessage(
  value: unknown,
  privateValues: readonly unknown[] = []
): string | undefined {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    /[\p{C}<>@]|https?:\/\/|(?:\d[ .()-]?){8}/iu.test(value) ||
    privateValues.some((s) => typeof s === 'string' && s.length > 0 && value.includes(s)) ||
    sanitizeErrorMessage(value) !== value
  )
    return undefined;
  return value;
}

export function refusalDetails(value: unknown, privateValues: readonly unknown[] = []) {
  const refusal_message = quoteRefusalMessage(value, privateValues);
  return refusal_message ? { refusal_message } : {};
}

/** Authentication remains definitive even when the carrier sends no usable JSON body. */
export async function authRefusalDetails(
  response: Response,
  field: 'message' | 'msg',
  privateValues: readonly unknown[],
  sanitize: (
    value: unknown,
    privateValues: readonly unknown[]
  ) => string | undefined = quoteRefusalMessage
) {
  try {
    const text = await boundedText(response);
    const refusal_message = text && sanitize(JSON.parse(text)?.[field], privateValues);
    return refusal_message ? { refusal_message } : {};
  } catch {
    return {};
  }
}
