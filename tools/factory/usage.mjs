// Read token usage and the model that answered from a CLI's own JSON output.
// Only what the CLI prints counts; anything missing or malformed is UNKNOWN,
// never 0 and never estimated. The input is the CLI's stdout only (not stderr
// or mixed logs), and a truncated stdout gives UNKNOWN. Which parser an adapter
// uses is declared in adapters.json and must be confirmed by that adapter's
// contract test before it is trusted.

export const UNKNOWN = 'UNKNOWN';

/** The last non-empty stdout line, parsed as one JSON object, or null. */
function finalJsonObject(stdout) {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return null;
  try {
    const obj = JSON.parse(lines[lines.length - 1]);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : UNKNOWN);

// One codex exec invocation is one turn. A partial or ambiguous stream is not a receipt.
function parseCodexUsage(stdout) {
  let completed = false;
  let usage;
  for (const line of stdout.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (completed) return UNKNOWN;
    try {
      const event = JSON.parse(line);
      if (typeof event?.type !== 'string') return UNKNOWN;
      if (event.type === 'turn.failed') return UNKNOWN;
      if (event.type === 'turn.completed') {
        completed = true;
        usage = event.usage;
      }
    } catch {
      return UNKNOWN;
    }
  }
  const input = count(usage?.input_tokens);
  const cachedInput = count(usage?.cached_input_tokens);
  const output = count(usage?.output_tokens);
  if (input === UNKNOWN || cachedInput === UNKNOWN || output === UNKNOWN || cachedInput > input)
    return UNKNOWN;
  const cacheHitPct = input === 0 ? UNKNOWN : Number(((cachedInput / input) * 100).toFixed(4));
  return { input, cachedInput, output, cacheHitPct };
}

/**
 * Parser `json-usage`: the final stdout line is a JSON object with `usage`
 * ({ input_tokens, output_tokens, cache_read_input_tokens?,
 * cache_creation_input_tokens? }) and the model in `model` or as the single
 * key of `modelUsage`.
 *
 * @param {string} stdout   the CLI's stdout, redacted
 * @param {string|null} parser
 * @param {{ truncated?: boolean }} [o]
 * @returns {{ tokens: object|'UNKNOWN', upstreamModel: string }}
 */
export function parseUsage(stdout, parser, { truncated = false } = {}) {
  const none = { tokens: UNKNOWN, upstreamModel: UNKNOWN };
  if (truncated || typeof stdout !== 'string') return none;
  if (parser === 'codex-jsonl') {
    return { tokens: parseCodexUsage(stdout), upstreamModel: UNKNOWN };
  }
  if (parser !== 'json-usage') return none;
  const obj = finalJsonObject(stdout);
  if (!obj) return none;

  let tokens = UNKNOWN;
  const u = obj.usage;
  if (u && typeof u === 'object' && !Array.isArray(u)) {
    const input = count(u.input_tokens);
    const output = count(u.output_tokens);
    // Without both main counts the record is not usable as a measurement.
    if (input !== UNKNOWN && output !== UNKNOWN) {
      tokens = {
        input,
        output,
        cacheRead: 'cache_read_input_tokens' in u ? count(u.cache_read_input_tokens) : UNKNOWN,
        cacheWrite:
          'cache_creation_input_tokens' in u ? count(u.cache_creation_input_tokens) : UNKNOWN,
      };
    }
  }

  let upstreamModel = UNKNOWN;
  if (typeof obj.model === 'string' && obj.model.trim()) upstreamModel = obj.model.trim();
  else if (obj.modelUsage && typeof obj.modelUsage === 'object') {
    const models = Object.keys(obj.modelUsage);
    // More than one model in one answer cannot be attributed to a single upstream.
    if (models.length === 1) upstreamModel = models[0];
  }
  return { tokens, upstreamModel };
}
