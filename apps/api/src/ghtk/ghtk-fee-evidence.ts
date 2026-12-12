import { quoteRefusalMessage } from '../quotes/quote-refusal';

// Inspect property names and numbers before JSON.parse discards duplicate keys and number spelling.
// JSON.parse still checks the full JSON grammar.
export function validFeeJson(text: string): boolean {
  const tokens =
    /"(?:[^"\\]|\\[\s\S])*"([ \t\r\n]*:)?|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|[[\]{}]/g;
  const containers: Array<{ keys: Set<string>; fee: boolean } | null> = [];
  let key: string | undefined;
  for (const [token, colon, number] of text.matchAll(tokens)) {
    const parent = containers.at(-1);
    if (token === '{' || token === '[') {
      const fee = containers.length === 1 && !!parent && key === 'fee';
      containers.push(token === '{' ? { keys: new Set(), fee } : null);
    } else if (token === '}' || token === ']') {
      containers.pop();
    } else if (colon && parent) {
      const name: string = JSON.parse(token.slice(0, -colon.length));
      if (parent.keys.has(name)) return false;
      parent.keys.add(name);
      key = name;
      continue;
    } else if (number && parent?.fee && (key === 'fee' || key === 'insurance_fee')) {
      if (!isIntegerLiteral(number)) return false;
    }
    key = undefined;
  }
  return true;
}

function isIntegerLiteral(literal: string): boolean {
  const [mantissa, exponent = '0'] = literal.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = whole + fraction;
  if (!/[1-9]/.test(digits)) return true;
  const lastNonzero = digits.search(/[1-9]0*$/);
  return Number(exponent) + digits.length - lastNonzero - 1 >= fraction.length;
}

function unescapeJsonString(value: string): string {
  return value.replace(/\\(?:u[\da-fA-F]{4}|["\\/bfnrt])/g, (escape) =>
    JSON.parse('"' + escape + '"')
  );
}

function containsPrivateValue(value: string, privateValue: string): boolean {
  const decoded = unescapeJsonString(value);
  if (value.includes(privateValue) || decoded.includes(privateValue)) return true;
  // Decode one form value so separators and malformed escapes cannot hide a credential.
  const form = new URLSearchParams('v=' + decoded.replaceAll('&', '%26')).get('v');
  return (
    form !== null &&
    (form.includes(privateValue) || unescapeJsonString(form).includes(privateValue))
  );
}

export function feeRefusalMessage(value: unknown, privateValues: readonly unknown[]) {
  const message = quoteRefusalMessage(value, privateValues);
  if (
    message &&
    !privateValues.some(
      (secret) => typeof secret === 'string' && secret && containsPrivateValue(message, secret)
    )
  )
    return message;
  return undefined;
}

// Refuse storage if any decoded string or key exposes a credential.
export function feeExchange(
  request_body: string,
  response_body: string,
  envelope: Record<string, unknown>,
  received_at_ms: number,
  privateValues: readonly (string | undefined)[]
) {
  const credentials = privateValues.filter((value): value is string => !!value);
  const pending: unknown[] = [envelope];
  if (
    credentials.some(
      (value) =>
        response_body.includes(value) ||
        request_body.includes(new URLSearchParams({ v: value }).toString().slice(2))
    )
  )
    return undefined;
  while (pending.length) {
    const value = pending.pop();
    if (
      typeof value === 'string' &&
      credentials.some((secret) => containsPrivateValue(value, secret))
    )
      return undefined;
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) pending.push(key, child);
    }
  }
  return { request_body, response_body, received_at_ms };
}

const tokenRefusal =
  /^(?:invalid (?:api )?token|(?:api )?token (?:is invalid|not found|không hợp lệ|hết hạn))\.?$/iu;
export function isFeeTokenRefusal(value: unknown) {
  return typeof value === 'string' && tokenRefusal.test(value.trim());
}
