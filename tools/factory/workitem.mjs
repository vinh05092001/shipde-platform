import { CODEX_PROFILE } from './codex-profiles.mjs';

// Validate a factory work item against the fields the runner relies on.
// Deliberately small: no schema library, only the rules the runner needs.

export const WORK_ITEM_ID = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/;
const SHA = /^[0-9a-f]{40}$/;
const HINT_FIELDS = { path: 240, symbol: 96, note: 180 };
const MAX_HINTS = 6;
const singleLine = (value, limit) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= limit &&
  !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
const RISKS = new Set(['L1', 'L2', 'L3', 'L4']);
const TOP = new Set([
  'id',
  'goal',
  'source',
  'baseSha',
  'risk',
  'allowedPaths',
  'acceptanceCriteria',
  'pendingDecision',
  'reproCheck',
  'targetHints',
  'verify',
  'writer',
  'writerProfile',
  'reviewer',
  'budget',
]);

/** @returns {string[]} every problem found; empty means valid */
export function validateWorkItem(item) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item))
    return ['work item must be an object'];
  for (const key of Object.keys(item)) if (!TOP.has(key)) errors.push(`unknown field: ${key}`);
  if (typeof item.id !== 'string' || !WORK_ITEM_ID.test(item.id))
    errors.push('id must look like FEAT-ABC-01');
  if (typeof item.goal !== 'string' || item.goal.trim().length < 10)
    errors.push('goal is too short');
  if (typeof item.baseSha !== 'string' || !SHA.test(item.baseSha))
    errors.push('baseSha must be a full 40-character commit');
  if (!RISKS.has(item.risk)) errors.push('risk must be L1, L2, L3 or L4');
  if (
    item.pendingDecision !== undefined &&
    (!singleLine(item.pendingDecision, 80) || !WORK_ITEM_ID.test(item.pendingDecision))
  )
    errors.push('pendingDecision must be a short decision ID');
  if (
    item.reproCheck !== undefined &&
    (typeof item.reproCheck !== 'string' || !/^[a-z0-9][a-z0-9:-]{0,79}$/u.test(item.reproCheck))
  )
    errors.push('reproCheck must be a catalog check ID');

  if (!Array.isArray(item.allowedPaths) || item.allowedPaths.length === 0) {
    errors.push('allowedPaths must list at least one path');
  } else {
    for (const p of item.allowedPaths) {
      if (typeof p !== 'string' || p.trim() === '')
        errors.push('allowedPaths entries must be strings');
      else if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..'))
        errors.push(`allowedPaths must be repo-relative: ${p}`);
    }
  }

  if (!Array.isArray(item.acceptanceCriteria) || item.acceptanceCriteria.length === 0) {
    errors.push('acceptanceCriteria must list at least one criterion');
  } else {
    item.acceptanceCriteria.forEach((ac, i) => {
      if (!ac || typeof ac.id !== 'string' || typeof ac.text !== 'string')
        errors.push(`acceptanceCriteria[${i}] needs id and text`);
    });
  }

  if (item.targetHints !== undefined) {
    if (!Array.isArray(item.targetHints) || item.targetHints.length > MAX_HINTS)
      errors.push('targetHints must be an array of at most six navigation hints');
    else
      item.targetHints.forEach((hint, i) => {
        if (
          !hint ||
          typeof hint !== 'object' ||
          Object.keys(hint).length !== 3 ||
          Object.entries(HINT_FIELDS).some(([key, limit]) => !singleLine(hint[key], limit))
        ) {
          errors.push('targetHints[' + i + '] needs only short single-line path, symbol and note');
        } else if (
          /[\\:]/.test(hint.path) ||
          hint.path.split('/').some((part) => !part || part === '.' || part === '..')
        ) {
          errors.push('targetHints[' + i + '].path must be a canonical repo-relative path');
        }
      });
  }

  // Verify steps are names from the trusted catalog (tools/factory/verify-catalog.json);
  // a work item never carries its own commands.
  if (!Array.isArray(item.verify) || item.verify.length === 0) {
    errors.push('verify must list at least one catalog step');
  } else {
    item.verify.forEach((v, i) => {
      if (typeof v !== 'string' || !/^[a-z0-9][a-z0-9:-]*$/.test(v))
        errors.push(`verify[${i}] must be a catalog step name`);
    });
  }

  if (typeof item.source !== 'string' || !item.source.startsWith('docs/product-spec/'))
    errors.push('source must be a spec path under docs/product-spec/');

  if (!item.writer || typeof item.writer.adapter !== 'string')
    errors.push('writer.adapter is required');
  if (item.writerProfile !== undefined) {
    if (typeof item.writerProfile !== 'string' || !CODEX_PROFILE.test(item.writerProfile))
      errors.push('writerProfile must be codex-1 through codex-5');
    if (item.writer?.adapter !== 'codex')
      errors.push('writerProfile is supported only by the Codex adapter');
    if (item.writer?.profile !== undefined && item.writer.profile !== item.writerProfile)
      errors.push('writerProfile must match writer.profile when both are present');
  }
  if (item.reviewer !== undefined && typeof item.reviewer?.adapter !== 'string')
    errors.push('reviewer.adapter must be a string');

  const b = item.budget;
  if (!b || typeof b !== 'object') {
    errors.push('budget is required');
  } else {
    if (!(typeof b.wallMinutes === 'number' && b.wallMinutes > 0 && b.wallMinutes <= 240))
      errors.push('budget.wallMinutes must be in (0, 240]');
    if (!(Number.isInteger(b.repairRounds) && b.repairRounds >= 0 && b.repairRounds <= 2))
      errors.push('budget.repairRounds must be 0, 1 or 2');
  }
  return errors;
}
