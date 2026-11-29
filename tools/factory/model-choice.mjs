// Which model and effort a writer asks for, read from model-tiers.json, and
// the adapter argv built from it. The runner and the adapter contract check
// both build argv here, so neither can hand a CLI a literal {model}. Each risk
// level names one model and effort per adapter; L3 and L4 must name the
// adapter's top step (POLICY.md, D6). There is no automatic escalation.

const RISKS = ['L1', 'L2', 'L3', 'L4'];
const TOP_ONLY = new Set(['L3', 'L4']);
const PLACEHOLDER = /\{(model|effort)\}/;

/** Replace {name} placeholders in adapter arguments. */
export function fillArgs(args, values) {
  return args.map((a) => a.replace(/\{(\w+)\}/g, (_, k) => (k in values ? values[k] : `{${k}}`)));
}

/** True when the adapter's arguments ask for a model or an effort. */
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
 * @returns {{ model: string, effort: string } | { error: string }}
 */
export function modelFor(tiers, adapterName, risk) {
  if (!RISKS.includes(risk)) return { error: `unknown risk level ${risk}` };
  const entry = tiers?.adapters?.[adapterName];
  if (!entry) return { error: `model-tiers.json has no entry for adapter ${adapterName}` };
  const step = entry.risks?.[risk];
  if (!isStep(step))
    return { error: `model-tiers.json has no ${risk} model and effort for ${adapterName}` };
  if (Array.isArray(entry.efforts) && !entry.efforts.includes(step.effort))
    return { error: `${adapterName} ${risk} uses effort ${step.effort}, not one the CLI accepts` };
  if (TOP_ONLY.has(risk)) {
    if (!isStep(entry.top))
      return { error: `model-tiers.json has no top step for adapter ${adapterName}` };
    if (step.model !== entry.top.model || step.effort !== entry.top.effort)
      return { error: `${risk} must use the top model and effort of ${adapterName}` };
  }
  return { model: step.model, effort: step.effort };
}

/**
 * The argv for one launch. An adapter that asks for a model gets the risk
 * level's choice; any {model} or {effort} left over is an error, never sent.
 * @returns {{ args: string[], choice: object|null } | { error: string }}
 */
export function materializeArgs(adapterName, adapter, { tiers, risk, values = {}, prefix = [] }) {
  let choice = null;
  if (needsModelChoice(adapter)) {
    choice = modelFor(tiers, adapterName, risk);
    if (choice.error) return { error: choice.error };
  }
  const args = fillArgs([...prefix, ...adapter.args], {
    ...values,
    ...(choice ? { model: choice.model, effort: choice.effort } : {}),
  });
  if (args.some((a) => PLACEHOLDER.test(a)))
    return { error: `adapter ${adapterName} argv still has a model or effort placeholder` };
  return { args, choice };
}
