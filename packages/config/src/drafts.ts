/** FEAT-COM-08 D3: a form draft lives this many days from its latest save unless configured. */
export const DEFAULT_FORM_DRAFT_TTL_DAYS = 7;
const MAX_FORM_DRAFT_TTL_DAYS = 90;

function validDays(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_FORM_DRAFT_TTL_DAYS
  );
}

/** Reads FORM_DRAFT_TTL_DAYS fail-closed: a set but invalid value is a configuration error. */
export function draftLimits(env: NodeJS.ProcessEnv, errors: string[]) {
  const raw = env.FORM_DRAFT_TTL_DAYS;
  if (raw === undefined || raw === '') return { FORM_DRAFT_TTL_DAYS: DEFAULT_FORM_DRAFT_TTL_DAYS };
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (validDays(value)) return { FORM_DRAFT_TTL_DAYS: value };
  errors.push(`FORM_DRAFT_TTL_DAYS (must be an integer between 1 and ${MAX_FORM_DRAFT_TTL_DAYS})`);
  return { FORM_DRAFT_TTL_DAYS: DEFAULT_FORM_DRAFT_TTL_DAYS };
}

/** The validated lifetime in milliseconds, or the default when a test injects partial config. */
export function resolveFormDraftTtlMs(config?: { FORM_DRAFT_TTL_DAYS?: number }): number {
  const days = validDays(config?.FORM_DRAFT_TTL_DAYS)
    ? config.FORM_DRAFT_TTL_DAYS
    : DEFAULT_FORM_DRAFT_TTL_DAYS;
  return days * 24 * 60 * 60 * 1000;
}
