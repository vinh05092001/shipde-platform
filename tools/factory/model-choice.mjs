// Which model and effort a writer round asks for, read from model-tiers.json.
// Each adapter has a ladder per risk level: round 0 uses the first step, and
// every failed round moves one step up, staying on the last step. L3 and L4
// must use the adapter's top step on every round (POLICY.md, D6), so a ladder
// that starts lower is refused rather than silently corrected.

const TOP_ONLY = new Set(['L3', 'L4']);
const PLACEHOLDER = /\{(model|effort)\}/;

/** True when the adapter's arguments ask the runner for a model or an effort. */
export function needsModelChoice(adapter) {
  return (adapter?.args ?? []).some((a) => PLACEHOLDER.test(a));
}

const isStep = (s) =>
  s &&
  typeof s.model === 'string' &&
  s.model.trim() !== '' &&
  typeof s.effort === 'string' &&
  s.effort.trim() !== '';

/**
 * @param {object} tiers        parsed model-tiers.json
 * @param {string} adapterName
 * @param {string} risk         L1..L4
 * @returns {{ ladder: {model: string, effort: string}[] } | { error: string }}
 */
export function modelLadder(tiers, adapterName, risk) {
  const entry = tiers?.adapters?.[adapterName];
  if (!entry) return { error: `model-tiers.json has no entry for adapter ${adapterName}` };
  const ladder = entry.ladders?.[risk];
  if (!Array.isArray(ladder) || ladder.length === 0)
    return { error: `model-tiers.json has no ${risk} ladder for adapter ${adapterName}` };
  const efforts = entry.efforts;
  for (const step of ladder) {
    if (!isStep(step))
      return { error: `${adapterName} ${risk} ladder has a step without model and effort` };
    if (Array.isArray(efforts) && !efforts.includes(step.effort))
      return {
        error: `${adapterName} ${risk} ladder uses effort ${step.effort}, not one the CLI accepts`,
      };
  }
  if (TOP_ONLY.has(risk)) {
    if (!isStep(entry.top))
      return { error: `model-tiers.json has no top step for adapter ${adapterName}` };
    const notTop = ladder.some((s) => s.model !== entry.top.model || s.effort !== entry.top.effort);
    if (notTop)
      return {
        error: `${risk} must use the top model and effort of ${adapterName} on every round`,
      };
  }
  return { ladder: ladder.map(({ model, effort }) => ({ model, effort })) };
}

/**
 * True only when the round failed because catalog checks ran to the end and
 * reported failures. A timeout, writer error, quota stop, missing counts or a
 * scope violation is not evidence that a stronger model is needed.
 */
export function confirmedRed(failures) {
  return failures.length > 0 && failures.every((f) => /^VERIFY_(?:FAILED|COUNTS): /.test(f));
}

/** The step for a round: one step up per failed round, capped at the last step. */
export function stepForRound(ladder, round) {
  return ladder[Math.min(round, ladder.length - 1)];
}
