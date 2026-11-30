import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const bucketId = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const [account, fiveHourBucket = '-', weeklyBucket = 'gemini-weekly', ...extra] =
  process.argv.slice(2);

try {
  const claude = account === 'claude';
  if (
    (!claude && !/^agy(?:0[1-9]|10)$/.test(account)) ||
    extra.length ||
    (claude && process.argv.length !== 3) ||
    (fiveHourBucket !== '-' && !bucketId.test(fiveHourBucket)) ||
    (weeklyBucket !== '-' && !bucketId.test(weeklyBucket)) ||
    (fiveHourBucket !== '-' && fiveHourBucket === weeklyBucket)
  ) {
    throw new Error();
  }
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 128 * 1024) throw new Error();
  }
  const status = JSON.parse(text);
  const fromAgy = (key) => {
    const bucket = status?.quota?.[key];
    if (
      key === '-' ||
      bucket?.disabled === true ||
      !Number.isFinite(bucket?.remaining_fraction) ||
      bucket.remaining_fraction < 0 ||
      bucket.remaining_fraction > 1 ||
      typeof bucket.reset_time !== 'string' ||
      !/(?:Z|[+-]\d\d:\d\d)$/i.test(bucket.reset_time)
    )
      return;
    return {
      used_percentage: Number((100 * (1 - bucket.remaining_fraction)).toFixed(6)),
      resets_at: Math.floor(Date.parse(bucket.reset_time) / 1000),
    };
  };
  const receipt = { updatedAt: Math.floor(Date.now() / 1000) };
  for (const [key, sub] of [
    ['fiveHour', claude ? status?.rate_limits?.five_hour : fromAgy(fiveHourBucket)],
    ['weekly', claude ? status?.rate_limits?.seven_day : fromAgy(weeklyBucket)],
  ]) {
    const pct = sub?.used_percentage;
    const reset = sub?.resets_at;
    if (
      Number.isFinite(pct) &&
      pct >= 0 &&
      pct <= 100 &&
      Number.isSafeInteger(reset) &&
      reset > 0 &&
      reset <= 8.64e12
    ) {
      receipt[key + 'UsedPct'] = pct;
      receipt[key + 'ResetAt'] = reset;
    }
  }
  if (Object.keys(receipt).length > 1) {
    const dir = path.join(homedir(), '.factory-cache', 'quota-snapshots');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temp, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(temp, path.join(dir, account + '.json'));
    } finally {
      await rm(temp, { force: true });
    }
  }
} catch {
  console.error('Quota snapshot could not be recorded.');
  process.exitCode = 1;
}
