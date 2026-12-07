'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

// Only the scratch preload calls this, with the booted Nest application's own provider.
function attach(prisma) {
  const role = process.env.SHIPDE_LB_POOL_ROLE;
  const scenario = process.env.SHIPDE_LB_POOL_CASE;
  const scratch = /^shipde-lb-([a-z][a-z0-9]{7,23})$/.exec(path.basename(__dirname));
  const url = new URL(process.env.DATABASE_URL);
  if (
    !scratch ||
    !['baseline', 'long_wait', 'extra_slot'].includes(scenario) ||
    !['api_a', 'api_b', 'worker'].includes(role) ||
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/shipde_lb_' + scratch[1] ||
    url.searchParams.get('application_name') !== 'lb_' + role
  ) {
    throw new Error('Pool probe requires the owned synthetic fixture');
  }
  const dir = path.join(__dirname, scenario);
  const count = role === 'worker' ? 1 : 2;
  function receipt(name, value) {
    const file = path.join(dir, role + '-' + name);
    fs.writeFileSync(file + '.tmp', JSON.stringify(value), { flag: 'wx' });
    fs.renameSync(file + '.tmp', file);
  }
  async function signal(name, deadline) {
    while (performance.now() < deadline) {
      if (fs.existsSync(path.join(dir, name))) return;
      await sleep(20);
    }
    throw new Error('Scratch signal expired');
  }
  async function query(fn) {
    const start = performance.now();
    let code = 'other';
    try {
      const rows = await fn();
      if (rows.length === 1 && rows[0].ok === 1) code = 'ok';
    } catch (error) {
      if (error?.code === 'P2024') code = 'P2024';
    }
    return [code, Math.round(performance.now() - start)];
  }
  async function run() {
    await signal('hold', performance.now() + 300_000);
    const deadline = performance.now() + 20_000;
    const holders = Promise.all(
      Array.from({ length: count }, () =>
        query(() => prisma.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock_shared(1243, 4)`)
      )
    );
    await signal('overflow', deadline);
    receipt('started', 1);
    const one = () => prisma.$queryRaw`SELECT 1 AS ok`;
    receipt('overflow', await query(one));
    const completed = (await holders).filter(([code]) => code === 'ok').length;
    receipt('holders', completed);
    await signal('recover', deadline);
    receipt('recovered', (await query(one))[0] === 'ok' ? 1 : 0);
  }
  run().catch(() => {
    process.exitCode = 1;
    receipt('failed', 1);
  });
}

module.exports = { attach };
