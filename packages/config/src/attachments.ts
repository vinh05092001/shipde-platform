export const attachmentDefaults = {
  DEFAULT_MAX_ATTACHMENT_SIZE_BYTES: 10 * 1024 * 1024,
  DEFAULT_ATTACHMENT_RETENTION_DAYS: 90,
} as const;

export const ATTACHMENT_DISALLOWED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.js',
  '.mjs',
  '.html',
  '.htm',
  '.svg',
  '.php',
  '.py',
  '.ps1',
  '.vbs',
  '.com',
  '.jar',
]);

export function attachmentLimits(env: NodeJS.ProcessEnv, errors: string[]) {
  function limit(key: string, fallback: number, max: number) {
    const raw = env[key];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!/^\d+$/.test(raw)) {
      errors.push(`${key} (must be a positive integer)`);
    } else if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      errors.push(`${key} (must be a positive integer between 1 and ${max})`);
    } else {
      return value;
    }
    return fallback;
  }

  return {
    MAX_ATTACHMENT_SIZE_BYTES: limit(
      'MAX_ATTACHMENT_SIZE_BYTES',
      attachmentDefaults.DEFAULT_MAX_ATTACHMENT_SIZE_BYTES,
      104857600
    ),
    ATTACHMENT_DEFAULT_RETENTION_DAYS: limit(
      'ATTACHMENT_DEFAULT_RETENTION_DAYS',
      attachmentDefaults.DEFAULT_ATTACHMENT_RETENTION_DAYS,
      3650
    ),
  };
}
