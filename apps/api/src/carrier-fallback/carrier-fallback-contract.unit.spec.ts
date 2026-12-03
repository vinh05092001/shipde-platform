import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { effectiveCapabilities } from '../carrier-capabilities/capability-catalog';
import { fallbackPlan, MATRIX_EVIDENCE_DATE } from './fallback-plan';

// FEAT-CAR-09 B (AC-CAR-09-08, D10): the answers the browser spec stubs are held to the OpenAPI
// response schemas and to the planner the live endpoint runs. The live supertest then reads the
// same plan from the real endpoint.
const FIXTURES = JSON.parse(
  readFileSync(resolve(__dirname, '../../../web/e2e/carrier-fallback-fixtures.json'), 'utf8')
);

// openapi-typescript (a root dev dependency) parses the contract with its own YAML reader.
const requireFromOpenapi = createRequire(require.resolve('openapi-typescript'));
const { parseYaml } = requireFromOpenapi('@redocly/openapi-core') as {
  parseYaml: (text: string) => Record<string, any>;
};
const SPEC = parseYaml(
  readFileSync(resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'), 'utf8')
);

type Schema = Record<string, any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const deref = (node: Schema): Schema => {
  if (!node.$ref) return node;
  const target = (node.$ref as string)
    .replace(/^#\//, '')
    .split('/')
    .reduce((at: Schema, key: string) => at[key], SPEC);
  return deref(target);
};

function typeOf(value: unknown) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

/** The JSON Schema keywords the getCarrierAccountFallback schemas use; anything else fails. */
function validate(value: unknown, node: Schema, at = '$'): string[] {
  const schema = deref(node);
  const known = [
    'type',
    'enum',
    'const',
    'required',
    'properties',
    'additionalProperties',
    'items',
    'format',
    'description',
    'example',
  ];
  const unknown = Object.keys(schema).filter((k) => !known.includes(k));
  if (unknown.length) return [`${at}: unsupported keywords ${unknown.join(',')}`];
  const errors: string[] = [];
  if (schema.type) {
    const types = ([] as string[]).concat(schema.type);
    const actual = typeOf(value);
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number')))
      return [`${at}: ${actual} is not ${types.join('|')}`];
  }
  if (schema.enum && !schema.enum.includes(value))
    errors.push(`${at}: ${String(value)} not in enum`);
  if ('const' in schema && schema.const !== value) errors.push(`${at}: not ${schema.const}`);
  if (schema.format === 'uuid' && !UUID.test(String(value))) errors.push(`${at}: not a uuid`);
  if (schema.format === 'date' && !DATE.test(String(value))) errors.push(`${at}: not a date`);
  if (typeOf(value) === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? [])
      if (!Object.hasOwn(obj, key)) errors.push(`${at}.${key}: missing`);
    for (const [key, child] of Object.entries(obj)) {
      const property = schema.properties?.[key];
      if (property) errors.push(...validate(child, property, `${at}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${at}.${key}: not allowed`);
    }
  }
  if (Array.isArray(value) && schema.items)
    value.forEach((child, i) => errors.push(...validate(child, schema.items, `${at}[${i}]`)));
  return errors;
}

const operation = SPEC.paths['/carrier-accounts/{id}/fallback'].get;
const responseSchema = (status: string): Schema =>
  deref(operation.responses[status]).content['application/json'].schema;

test('AC-CAR-09-08 the stubbed plan and errors validate against the getCarrierAccountFallback schemas', () => {
  assert.deepEqual(validate(FIXTURES.plan, responseSchema('200')), []);
  for (const [status, body] of Object.entries(FIXTURES.errors)) {
    assert.ok(operation.responses[status], `status ${status} is declared`);
    assert.deepEqual(validate(body, responseSchema(status)), [], `status ${status}`);
  }
  // The validator is not vacuous: an extra key, a wrong enum and a missing field are caught.
  const plan = FIXTURES.plan;
  const broken = [
    { ...plan, extra: true },
    { ...plan, data: { ...plan.data, carrier_code: 'DHL' } },
    {
      ...plan,
      data: { ...plan.data, capabilities: [{ ...plan.data.capabilities[0], reason: 1 }] },
    },
    { success: true, data: plan.data },
  ];
  for (const body of broken) assert.notDeepEqual(validate(body, responseSchema('200')), []);
});

test('AC-CAR-09-08 the stubbed plan is what the endpoint plans for the supertest account', () => {
  // carrier-fallback-live.supertest.spec.ts: an ACTIVE sandbox ACTION GHN account, no registry
  // rows, healthy, with its CREATE circuit open.
  const account = {
    carrier_code: 'GHN',
    status: 'ACTIVE',
    environment: 'sandbox',
    permission_profile: 'ACTION',
  };
  const views = effectiveCapabilities('GHN', 'sandbox', []);
  const capabilities = fallbackPlan(account, {
    health: 'HEALTHY',
    openCircuits: new Set(['CREATE']),
    registry: new Map(views.map((v) => [v.capability, v])),
  });
  const { data } = FIXTURES.plan;
  assert.deepEqual(data.capabilities, capabilities);
  assert.equal(data.carrier_code, account.carrier_code);
  assert.equal(data.account_status, account.status);
  assert.equal(data.evidence_date, MATRIX_EVIDENCE_DATE);
  assert.equal(data.account_id, FIXTURES.account_id);
  // The error stubs carry the codes the A1 supertest asserts for those statuses.
  assert.equal(FIXTURES.errors['403'].error.code, 'FORBIDDEN');
  assert.equal(FIXTURES.errors['404'].error.code, 'RESOURCE_NOT_FOUND');
  assert.equal(FIXTURES.errors['401'].error.next_action, 'LOGIN');
});
