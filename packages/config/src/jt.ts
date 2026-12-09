export const JT_SANDBOX = 'https://demoopenapi.jtexpress.vn';
export const JT_PRODUCTION = 'https://ylopenapi.jtexpress.vn';

export function jtOrigin(base?: string) {
  const origin = (base ?? JT_SANDBOX).replace(/\/$/, '');
  return origin === JT_SANDBOX || origin === JT_PRODUCTION ? origin : null;
}
