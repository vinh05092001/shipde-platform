import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';

for (const [event, trigger] of [
  ['uncaughtException', "setImmediate(() => { throw new Error('private-canary'); })"],
  ['unhandledRejection', "Promise.reject(new Error('private-canary'))"],
]) {
  it(`writes one safe diagnostic and exits for ${event}`, () => {
    const source =
      "import { installCrashHandlers } from './crash-handlers.ts'; installCrashHandlers(); " +
      trigger;
    const child = spawnSync(process.execPath, ['-e', source], {
      cwd: __dirname,
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    const line = JSON.parse(child.stderr.trim());
    assert.equal(line.message, event);
    assert.equal(line.level, 'error');
    assert.equal(line.service, 'api');
    assert.doesNotMatch(child.stderr, /private-canary/);
  });
}
