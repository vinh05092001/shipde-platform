// Redact secrets and bound the size of a log the runner keeps.
// Patterns cover common token shapes and KEY=value lines whose name says it is
// a secret. This is a safety net, not a guarantee: writers and verify steps get
// an allowlisted environment, so secrets should not reach the log at all.
import fs from 'node:fs';

const PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[=:]\s*\S+/g,
];

export const MAX_LOG_BYTES = 2 * 1024 * 1024;
const HEAD_BYTES = 256 * 1024;

export function redact(text) {
  let out = text;
  for (const re of PATTERNS) {
    // With a capture group the group is a label to keep ("Bearer ", "API_KEY");
    // without one the second argument is a numeric offset.
    out = out.replace(re, (_match, label) =>
      typeof label === 'string'
        ? `${/\s$/.test(label) ? label : `${label}=`}[REDACTED]`
        : '[REDACTED]'
    );
  }
  return out;
}

/** Keep the head and the tail when a log is too large; the middle is dropped. */
export function bound(text, max = MAX_LOG_BYTES) {
  if (Buffer.byteLength(text) <= max) return text;
  const buf = Buffer.from(text);
  const head = buf.subarray(0, HEAD_BYTES).toString();
  const tail = buf.subarray(buf.length - (max - HEAD_BYTES)).toString();
  return `${head}\n... [${buf.length - max} bytes dropped by the runner] ...\n${tail}`;
}

/** Rewrite a log file in place, redacted and bounded. Returns the new text. */
export function sanitiseLogFile(file) {
  const text = bound(redact(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, text, 'utf8');
  return text;
}
