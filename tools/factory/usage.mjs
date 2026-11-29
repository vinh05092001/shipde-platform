// Read token usage and the model that answered from a CLI's own JSON output.
// Only what the CLI prints counts; anything missing is reported as UNKNOWN,
// never estimated. Which parser an adapter uses is declared in adapters.json
// and must be confirmed by that adapter's contract test before it is trusted.

const UNKNOWN = 'UNKNOWN';

/** Last top-level JSON object in the text that parses, or null. */
function lastJsonObject(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // Not a complete object on one line; keep looking.
    }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Parser `json-usage`: an object with `usage` ({ input_tokens, output_tokens,
 * cache_read_input_tokens, cache_creation_input_tokens }) and the model in
 * `model` or as the keys of `modelUsage`.
 *
 * @returns {{ tokens: object|'UNKNOWN', upstreamModel: string|'UNKNOWN' }}
 */
export function parseUsage(text, parser) {
  if (parser !== 'json-usage') return { tokens: UNKNOWN, upstreamModel: UNKNOWN };
  const obj = lastJsonObject(text);
  if (!obj || typeof obj !== 'object') return { tokens: UNKNOWN, upstreamModel: UNKNOWN };
  const u = obj.usage;
  const tokens =
    u && typeof u === 'object'
      ? {
          input: num(u.input_tokens),
          output: num(u.output_tokens),
          cacheRead: num(u.cache_read_input_tokens),
          cacheWrite: num(u.cache_creation_input_tokens),
        }
      : UNKNOWN;
  let upstreamModel = UNKNOWN;
  if (typeof obj.model === 'string' && obj.model) upstreamModel = obj.model;
  else if (obj.modelUsage && typeof obj.modelUsage === 'object') {
    const models = Object.keys(obj.modelUsage);
    if (models.length) upstreamModel = models.sort().join('+');
  }
  return { tokens, upstreamModel };
}
