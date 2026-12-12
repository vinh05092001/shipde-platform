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

const MAX_DECODING_PASSES = 4;

// A plus may be literal or a form-encoded space, and the two can mix in one value, so both sides
// are compared with every plus and space folded to one character. This can only over-match.
const foldPlusSpace = (text: string) => text.replace(/[+ ]/g, ' ');

function containsPrivateValue(value: string, credentials: readonly unknown[]): boolean {
  const folded = foldPlusSpace(value);
  return credentials.some(
    (secret) =>
      typeof secret === 'string' &&
      secret &&
      (value.includes(secret) || folded.includes(foldPlusSpace(secret)))
  );
}

function percentDecode(value: string, plusIsSpace: boolean): string {
  // Decode as one value so separators and malformed escapes cannot hide a credential.
  const plus = plusIsSpace ? '+' : '%2B';
  return new URLSearchParams('v=' + value.replaceAll('&', '%26').replaceAll('+', plus)).get('v')!;
}

function unsafeFeeText(value: string, credentials: readonly unknown[]): boolean {
  // Every pass decodes each candidate both ways: a plus may be literal or a form-encoded space,
  // and the two can mix within one value (for example `a%2Bb+c` for the credential `a+b c`).
  let candidates = new Set([value]);
  for (let pass = 0; pass < MAX_DECODING_PASSES; pass++) {
    const next = new Set<string>();
    for (const candidate of candidates) {
      const unescaped = unescapeJsonString(candidate);
      if (
        containsPrivateValue(candidate, credentials) ||
        containsPrivateValue(unescaped, credentials)
      )
        return true;
      for (const plusIsSpace of [false, true]) {
        const decoded = percentDecode(unescaped, plusIsSpace);
        if (decoded !== candidate) next.add(decoded);
      }
    }
    if (!next.size) return false;
    candidates = next;
  }
  return true;
}

export function feeRefusalMessage(value: unknown, privateValues: readonly unknown[]) {
  const message = quoteRefusalMessage(value, privateValues);
  return message && !unsafeFeeText(message, privateValues) ? message : undefined;
}

// The fee API is GET. Preserve the exact wire query and response only after validation.
export function feeExchange(
  query: string,
  response_body: string,
  envelope: Record<string, unknown>,
  received_at_ms: number,
  credentials: readonly string[]
) {
  const request_body = JSON.stringify({ query });
  const pending: unknown[] = [request_body, response_body, envelope];
  for (const [key, value] of new URLSearchParams(query)) pending.push(key, value);
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === 'string' && unsafeFeeText(value, credentials)) return undefined;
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
