import { maskIdentifier } from '../invitations/invitations.service';
export function sanitizeMetadataFilters(
  filters?: Record<string, unknown>,
  hasPiiUnmask = false
): Record<string, unknown> {
  if (!filters) return {};
  const maskValue = (key: string, val: unknown): unknown => {
    if (typeof val === 'string') {
      if (hasPiiUnmask) return val;
      const isPiiKey =
        /(email|phone|contact|recipient|customer|user_name|user_id|identity|tax)/i.test(key);
      if (
        /^(from_date|to_date|period_start|period_end)$/.test(key) &&
        /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(val) &&
        !Number.isNaN(Date.parse(val))
      ) {
        return val;
      }
      return isPiiKey ? maskIdentifier(val) : maskEmbeddedPii(val);
    }
    if (Array.isArray(val)) {
      return val.map((item) => maskValue(key, item));
    }
    if (val && typeof val === 'object') {
      const nested: Record<string, unknown> = {};
      for (const [childKey, childVal] of Object.entries(val as Record<string, unknown>)) {
        nested[childKey] = maskValue(childKey, childVal);
      }
      return nested;
    }
    return val;
  };
  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(filters)) {
    sanitized[key] = maskValue(key, val);
  }
  return sanitized;
}

const EMBEDDED_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const EMBEDDED_PHONE_RE = /\+?\d[\d\s.\-()]*\d/g;
function maskEmbeddedPii(value: string): string {
  let masked = value.replace(EMBEDDED_EMAIL_RE, (token) => maskIdentifier(token));
  masked = masked.replace(EMBEDDED_PHONE_RE, (token) => {
    const digits = token.replace(/\D/g, '');
    if (digits.length < 7) return token;
    return maskIdentifier(token);
  });
  return masked;
}
