const MAX_SYNC_EXPORT_ROWS = 10_000;

export function resolveExportMaxRows(configuredMax?: number): number {
  if (
    typeof configuredMax === 'number' &&
    Number.isSafeInteger(configuredMax) &&
    configuredMax >= 1 &&
    configuredMax <= 1000000
  ) {
    return Math.min(configuredMax, MAX_SYNC_EXPORT_ROWS);
  }
  const envVal = process.env.EXPORT_MAX_ROWS ? Number(process.env.EXPORT_MAX_ROWS) : NaN;
  if (Number.isSafeInteger(envVal) && envVal >= 1 && envVal <= 1000000) {
    return Math.min(envVal, MAX_SYNC_EXPORT_ROWS);
  }
  return MAX_SYNC_EXPORT_ROWS;
}

export function resolveExportJobTtlSeconds(configuredTtl?: number): number {
  if (
    typeof configuredTtl === 'number' &&
    Number.isSafeInteger(configuredTtl) &&
    configuredTtl >= 300 &&
    configuredTtl <= 2592000
  ) {
    return configuredTtl;
  }
  const envVal = process.env.EXPORT_JOB_TTL_SECONDS
    ? Number(process.env.EXPORT_JOB_TTL_SECONDS)
    : NaN;
  if (Number.isSafeInteger(envVal) && envVal >= 300 && envVal <= 2592000) {
    return envVal;
  }
  return 86400;
}

export function resolveExportRuleVersion(configuredVersion?: string): string {
  if (configuredVersion && configuredVersion.trim().length > 0) {
    return configuredVersion.trim();
  }
  if (process.env.EXPORT_RULE_VERSION && process.env.EXPORT_RULE_VERSION.trim().length > 0) {
    return process.env.EXPORT_RULE_VERSION.trim();
  }
  return 'RULES_V1_2026';
}
