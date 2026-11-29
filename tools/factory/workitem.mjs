// Validate a factory work item against the fields the runner relies on.
// Deliberately small: no schema library, only the rules the runner needs.

const ID = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/;
const SHA = /^[0-9a-f]{40}$/;
const RISKS = new Set(['L1', 'L2', 'L3', 'L4']);
const TOP = new Set([
  'id',
  'goal',
  'source',
  'baseSha',
  'risk',
  'allowedPaths',
  'acceptanceCriteria',
  'verify',
  'writer',
  'reviewer',
  'budget',
]);

/** @returns {string[]} every problem found; empty means valid */
export function validateWorkItem(item) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item))
    return ['work item must be an object'];
  for (const key of Object.keys(item)) if (!TOP.has(key)) errors.push(`unknown field: ${key}`);
  if (typeof item.id !== 'string' || !ID.test(item.id))
    errors.push('id must look like FEAT-ABC-01');
  if (typeof item.goal !== 'string' || item.goal.trim().length < 10)
    errors.push('goal is too short');
  if (typeof item.baseSha !== 'string' || !SHA.test(item.baseSha))
    errors.push('baseSha must be a full 40-character commit');
  if (!RISKS.has(item.risk)) errors.push('risk must be L1, L2, L3 or L4');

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
