// Preloaded by repro-driver.mjs into `bun test` (Bun has no node:test `run()` events with
// assertion details). It replaces node:test's `test` with a wrapper that records, for every
// case the holdout declares, whether it was skipped, passed or failed and the failing error's
// code, generatedMessage and message. The record is written once, after all tests, to the
// file named by FACTORY_REPRO_RECORD. No record means no evidence: the driver says UNKNOWN.
import { writeFileSync } from 'node:fs';
import { afterAll, mock, test as bunTest } from 'bun:test';
import * as nodeTest from 'node:test';

const recordFile = process.env.FACTORY_REPRO_RECORD;
const cases = [];

function register(name, options, fn) {
  if (typeof options === 'function') [fn, options] = [options, {}];
  const record = { name, skip: Boolean(options?.skip), todo: Boolean(options?.todo) };
  cases.push(record);
  if (record.skip || record.todo || typeof fn !== 'function') return bunTest.skip(name, () => {});
  return bunTest(name, async () => {
    const context = {
      name,
      skip: () => (record.skip = true),
      todo: () => (record.todo = true),
    };
    try {
      await fn(context);
      record.passed = true;
    } catch (error) {
      record.passed = false;
      record.error = {
        code: error?.code,
        generatedMessage: error?.generatedMessage,
        message: String(error?.message ?? ''),
      };
      throw error;
    }
  });
}
const optionsWith = (extra, options, fn) =>
  typeof options === 'function' ? [{ ...extra }, options] : [{ ...options, ...extra }, fn];
register.skip = (name, options, fn) => register(name, ...optionsWith({ skip: true }, options, fn));
register.todo = (name, options, fn) => register(name, ...optionsWith({ todo: true }, options, fn));

mock.module('node:test', () => ({ ...nodeTest, default: register, test: register, it: register }));
afterAll(() => {
  if (recordFile) writeFileSync(recordFile, JSON.stringify(cases));
});
