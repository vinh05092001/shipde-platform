import { CanonicalApiException } from '../auth/auth.service';

export const carriers = ['ghn_sandbox', 'ghn_production', 'jt_sandbox', 'jt_production'] as const;
export const flags = ['ghn_station_lookup', 'ghn_otp_linking', 'maps_embed'] as const;
export const keys = [...carriers, 'google_maps_browser', ...flags] as const;
export type CarrierSetting = (typeof carriers)[number];
export type Flag = (typeof flags)[number];
export type Key = (typeof keys)[number];
export type Value = { primary: string; secondary?: string };
type Command = { revision: string | null; value: Value | boolean | null };

const isMember = <T extends string>(values: readonly T[], key: string): key is T =>
  (values as readonly string[]).includes(key);
export const isFlag = (key: string): key is Flag => isMember(flags, key);
export const isCarrier = (key: string): key is CarrierSetting => isMember(carriers, key);
const invalid = () => new CanonicalApiException(400, 'VALIDATION_ERROR', 'Cấu hình không hợp lệ');

export function settingKey(key: string): Key {
  if (!isMember(keys, key)) throw invalid();
  return key;
}

function object(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  return input as Record<string, unknown>;
}

function text(input: unknown, max: number) {
  // At least five characters: a four-character suffix must never reveal the whole value.
  if (
    typeof input !== 'string' ||
    input.length < 5 ||
    input.length > max ||
    !/^[\x21-\x7e]+$/.test(input)
  )
    throw invalid();
  return input;
}

export function secret(key: Key, input: unknown): Value {
  const raw = object(input);
  if (Object.keys(raw).length !== (isCarrier(key) ? 2 : 1)) throw invalid();
  const primary = text(raw.primary, 4096);
  if (!isCarrier(key)) return { primary };
  if (key.startsWith('ghn_')) {
    const id = raw.secondary;
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,31}$/.test(id)) throw invalid();
    return { primary, secondary: id };
  }
  return { primary, secondary: text(raw.secondary, 128) };
}

export function command(key: Key, input: unknown): Command {
  const { revision, value, ...extra } = object(input);
  if (
    Object.keys(extra).length ||
    (revision !== null &&
      (typeof revision !== 'string' ||
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(revision)))
  )
    throw invalid();
  if (isFlag(key)) {
    if (typeof value !== 'boolean') throw invalid();
    return { revision, value };
  }
  return { revision, value: value === null ? null : secret(key, value) };
}

export function suffix(value?: string) {
  // Legacy env values may be short; do not return them in full.
  return value && value.length > 4 && /^[\x21-\x7e]+$/.test(value) ? value.slice(-4) : null;
}
