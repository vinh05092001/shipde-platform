/**
 * FEAT-BIL-03 D10: prepaid renewal stays closed in production until the operator has replaced the
 * sample plans and prices and accounting has approved the VAT treatment. Development and test
 * default to open so local fixtures keep working.
 */
export function billingRenewalLimits(env: NodeJS.ProcessEnv, errors: string[]) {
  const raw = env.BILLING_RENEWAL_ENABLED;
  if (raw !== undefined && raw !== '' && raw !== 'true' && raw !== 'false') {
    errors.push('BILLING_RENEWAL_ENABLED (must be true or false)');
  }
  return { BILLING_RENEWAL_ENABLED: resolveBillingRenewalEnabled(env) };
}

/** Request-time read. Fails closed: an invalid value keeps renewal off. */
export function resolveBillingRenewalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.BILLING_RENEWAL_ENABLED;
  if (raw === undefined || raw === '') return (env.NODE_ENV || 'development') !== 'production';
  return raw === 'true';
}
