import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { isDateTime } from '../src/features/shipment-drafts/date-time';

// Checks a stubbed answer against the response schema docs/product-spec/contracts/openapi.yaml
// declares for that operation and status, so a browser journey over stubs cannot drift from the
// contract the live API is tested against. Covers the JSON Schema keywords the contract uses for
// these responses; an unknown keyword is reported, never ignored. Run with cwd = apps/web.
type Schema = Record<string, unknown>;
const HANDLED = new Set([
  ...['$ref', 'allOf', 'oneOf', 'type', 'enum', 'required', 'properties', 'additionalProperties'],
  ...[
    'items',
    'minItems',
    'maxItems',
    'uniqueItems',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'pattern',
  ],
  ...['format', 'dependentRequired', 'dependentSchemas', 'description', 'example', 'default'],
  ...['const', 'nullable'],
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let spec: Schema | undefined;
function openapi(): Schema {
  if (!spec) {
    // openapi-typescript (root devDependency, used by contract:check) ships Redocly's YAML parser.
    const root = createRequire(resolve('package.json'));
    const redocly = createRequire(root.resolve('openapi-typescript'))('@redocly/openapi-core');
    const text = readFileSync(resolve('../../docs/product-spec/contracts/openapi.yaml'), 'utf8');
    spec = redocly.parseYaml(text) as Schema;
  }
  return spec;
}

function deref(node: Schema): Schema {
  const ref = node.$ref;
  if (typeof ref !== 'string') return node;
  let target: unknown = openapi();
  for (const part of ref.replace(/^#\//, '').split('/')) target = (target as Schema)[part];
  if (!target || typeof target !== 'object') throw new Error(`unresolved ${ref}`);
  return deref(target as Schema);
}

const isObject = (v: unknown): v is Schema =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
function typeOk(type: string, v: unknown): boolean {
  if (type === 'null') return v === null;
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (type === 'array') return Array.isArray(v);
  if (type === 'object') return isObject(v);
  return typeof v === type;
}

function check(raw: Schema, v: unknown, at: string, out: string[]): void {
  const s = deref(raw);
  for (const k of Object.keys(s)) if (!HANDLED.has(k)) out.push(`${at}: unhandled keyword ${k}`);
  for (const part of (s.allOf as Schema[] | undefined) ?? []) check(part, v, at, out);
  if (Array.isArray(s.oneOf)) {
    const ok = s.oneOf.filter((part: Schema) => {
      const errs: string[] = [];
      check(part, v, at, errs);
      return errs.length === 0;
    });
    if (ok.length !== 1) out.push(`${at}: matches ${ok.length} oneOf branches`);
  }
  // OpenAPI 3.0 `nullable`, which this contract still uses beside 3.1 type lists.
  if (s.nullable === true && v === null) return;
  if (Object.hasOwn(s, 'const') && v !== s.const) out.push(`${at}: not ${String(s.const)}`);
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
    if (!types.some((t) => typeOk(t, v))) return void out.push(`${at}: not ${types.join('|')}`);
  }
  if (Array.isArray(s.enum) && !s.enum.includes(v)) out.push(`${at}: not in enum`);
  if (typeof v === 'string') {
    const length = [...v].length;
    if (typeof s.minLength === 'number' && length < s.minLength) out.push(`${at}: too short`);
    if (typeof s.maxLength === 'number' && length > s.maxLength) out.push(`${at}: too long`);
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v))
      out.push(`${at}: does not match ${s.pattern}`);
    if (s.format === 'uuid' && !UUID.test(v)) out.push(`${at}: not a uuid`);
    if (s.format === 'date-time' && !isDateTime(v)) out.push(`${at}: not an RFC 3339 date-time`);
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) out.push(`${at}: below ${s.minimum}`);
    if (typeof s.maximum === 'number' && v > s.maximum) out.push(`${at}: above ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) out.push(`${at}: too few items`);
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${at}: too many`);
    if (s.uniqueItems === true && new Set(v.map((item) => JSON.stringify(item))).size !== v.length)
      out.push(`${at}: duplicate items`);
    if (isObject(s.items))
      v.forEach((item, i) => check(s.items as Schema, item, `${at}[${i}]`, out));
  }
  if (isObject(v)) {
    for (const key of (s.required as string[] | undefined) ?? [])
      if (!Object.hasOwn(v, key)) out.push(`${at}: missing ${key}`);
    const props = (s.properties as Record<string, Schema> | undefined) ?? {};
    for (const [key, value] of Object.entries(v)) {
      if (props[key]) check(props[key], value, `${at}.${key}`, out);
      else if (s.additionalProperties === false) out.push(`${at}: undeclared ${key}`);
      else if (isObject(s.additionalProperties))
        check(s.additionalProperties, value, `${at}.${key}`, out);
    }
    for (const [key, needs] of Object.entries((s.dependentRequired as Schema) ?? {}))
      if (Object.hasOwn(v, key))
        for (const n of needs as string[]) if (!Object.hasOwn(v, n)) out.push(`${at}: needs ${n}`);
    for (const [key, dep] of Object.entries((s.dependentSchemas as Schema) ?? {}))
      if (Object.hasOwn(v, key)) check(dep as Schema, v, at, out);
  }
}

/** Every way `body` breaks the schema declared for `operationId` answering `status`; [] if none. */
export function contractErrors(operationId: string, status: number, body: unknown): string[] {
  for (const item of Object.values(openapi().paths as Record<string, Schema>))
    for (const op of Object.values(item))
      if (isObject(op) && op.operationId === operationId) {
        const declared = (op.responses as Schema)[String(status)];
        if (!isObject(declared)) return [`${operationId} declares no ${status} response`];
        const media = (deref(declared).content as Schema | undefined)?.['application/json'];
        if (!isObject(media) || !isObject(media.schema))
          return [`${operationId} ${status} has no JSON schema`];
        const out: string[] = [];
        check(media.schema, body, '$', out);
        return out;
      }
  return [`unknown operation ${operationId}`];
}
