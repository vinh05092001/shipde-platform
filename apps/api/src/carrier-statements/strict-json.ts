/** A JSON number literal that is exactly an integer: no fraction, exponent or `-0`. */
const INTEGER_LITERAL = /^(0|-?[1-9][0-9]*)$/;

/**
 * True when any object in valid JSON text names a key twice (JSON.parse silently keeps the last).
 * Keys are compared after unescaping, so `"a"` and `"a"` are the same key. Text that is not
 * valid JSON may answer either way; callers parse first.
 */
export function hasDuplicateKey(text: string): boolean {
  // One entry per open container: the keys seen so far for an object, null for an array.
  const stack: Array<{ keys: Set<string> | null; expectKey: boolean }> = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = stack[stack.length - 1];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      // Unterminated string: not valid JSON (JSON.parse rejects it); never scan past the end.
      if (end >= text.length) return false;
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = end;
    } else if (ch === '{' || ch === '[') {
      stack.push({ keys: ch === '{' ? new Set() : null, expectKey: ch === '{' });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === ',' && top?.keys) {
      top.expectKey = true;
    }
  }
  return false;
}

/**
 * FEAT-IMP-04 D16/D17: the one strict JSON reader of the carrier-statements module, for client
 * text (upload body, list cursor) and stored JSONB text alike. JSON.parse turns
 * `1.00000000000000001` into 1, so every number is checked on its source literal (Node >= 21
 * reviver context): anything but a plain safe integer literal is rejected, and so is a missing
 * source. A key named twice in any object is rejected too. Throws on anything it does not accept;
 * each caller maps that to its own answer (400 for client text, 500 for stored data).
 */
export function strictJson(text: string): unknown {
  const value: unknown = JSON.parse(text, (_key, item: unknown, context?: { source?: string }) => {
    if (typeof item !== 'number') return item;
    const source = context?.source;
    if (source === undefined || !INTEGER_LITERAL.test(source) || !Number.isSafeInteger(item)) {
      throw new SyntaxError('non-integer number');
    }
    return item;
  });
  if (hasDuplicateKey(text)) throw new SyntaxError('duplicate key');
  return value;
}
