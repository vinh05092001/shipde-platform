import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { connect, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { applyBodyParsers } from '../body-parsers';
import {
  expressTarget,
  registerSettlementPolicyPathGuard,
  rewriteSettlementPolicyPath,
} from './settlement-policy-path-guard';

const B = '\\';
const P = '/api/v1/policies/settlement';
// The Express and router copies Nest really runs, resolved the way platform-express loads them.
const nestRequire = createRequire(require.resolve('@nestjs/platform-express'));
const expressPath = nestRequire.resolve('express');
const express = createRequire(expressPath)('express');
const parseurl = createRequire(createRequire(expressPath).resolve('router'))('parseurl');

test('AC-SET-01-12 an undecodable policy id reaches the guards as a fixed unknown id', () => {
  const id = randomUUID();
  for (const verb of ['', '/submit', '/approve', '/reject']) {
    const v = verb.toUpperCase();
    for (const [url, out] of [
      [`${P}/%FF${verb}`, `${P}/invalid${verb}`],
      [`http://h${P}/%FF${verb}`, `${P}/invalid${verb}`],
      [`http://h${P}/%FF${verb.replace('/', B)}`, `${P}/invalid${verb}`],
      [`HTTP://H${P}/%FF${verb}${B}`, `${P}/invalid${verb}/`],
      [`${P}/%FF${verb}/`, `${P}/invalid${verb}/`],
      [`${P}/%FF${verb}?x=%FF&y=1`, `${P}/invalid${verb}?x=%FF&y=1`],
      [`http://h${P}/%FF${verb}/?x=1#frag`, `${P}/invalid${verb}/?x=1`],
      [`/API/V1/Policies/Settlement/%E0%A4%A${v}`, `/API/V1/Policies/Settlement/invalid${v}`],
      [
        `http://h/API/V1/POLICIES/SETTLEMENT/%ff${v}/?Q=1`,
        `/API/V1/POLICIES/SETTLEMENT/invalid${v}/?Q=1`,
      ],
    ])
      assert.equal(rewriteSettlementPolicyPath(url), out, url);
    // Decodable ids and other targets are untouched.
    for (const url of [`${P}/${id}${verb}`, `http://h${P}/${id}${verb}?x=%FF`, `${P}?page=%FF`])
      assert.equal(rewriteSettlementPolicyPath(url), url);
  }
  // Origin form keeps `\` in the pathname, so Express sees one id segment `%FF\approve`.
  assert.equal(rewriteSettlementPolicyPath(`${P}/%FF${B}approve`), `${P}/invalid`);
});

test('AC-SET-01-12 the guard reads the pathname and search exactly as Express parseurl does', () => {
  const corpus = [
    `${P}/%FF`,
    `${P}/%FF${B}approve?x=1`,
    `http://h${P}/%FF${B}approve`,
    `http://u:p@h:8080${P}/%FF${B}approve${B}?a=${B}b#f`,
    `HTTP://H${P}/%ff/REJECT/`,
    `${P}/%FF/approve#x`,
    `${P}/%FF/approve?x=1#y`,
    `${P}/a b/%FF`,
    `//h${P}/%FF`,
    `${P}/%FF /approve`,
    `*`,
    `h${P}/%FF`,
  ];
  for (const url of corpus) {
    const real = parseurl({ url });
    assert.deepEqual(expressTarget(url), { pathname: real.pathname, search: real.search }, url);
  }
});

async function send(port: number, method: string, target: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  // write, not end: a half-closed client socket drops a deferred (404) response.
  socket.write(
    `${method} ${target} HTTP/1.1\r\nHost: h\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`
  );
  let text = '';
  for await (const chunk of socket) text += chunk.toString();
  const status = text.slice(9, 12);
  return status === '200' ? text.slice(text.indexOf('\r\n\r\n') + 4) : `status ${status}`;
}

test('AC-SET-01-12 real Express routing keeps the review action for absolute-form targets', async () => {
  const app = express();
  registerSettlementPolicyPathGuard(app);
  app.get(`${P}/:id`, (req: any, res: any) => res.send(`get ${req.params.id}`));
  for (const verb of ['submit', 'approve', 'reject'])
    app.post(`${P}/:id/${verb}`, (req: any, res: any) => res.send(`${verb} ${req.params.id}`));
  app.use((err: unknown, _req: unknown, res: any, _next: unknown) => res.status(599).send('error'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    for (const verb of ['submit', 'approve', 'reject']) {
      for (const target of [
        `http://h${P}/%FF${B}${verb}`,
        `HTTP://H${P.toUpperCase()}/%FF/${verb.toUpperCase()}/?x=1`,
        `${P}/%FF/${verb}/`,
      ])
        assert.equal(await send(port, 'POST', target), `${verb} invalid`, target);
    }
    assert.equal(await send(port, 'GET', `http://h${P}/%FF/?x=1`), 'get invalid');
    assert.equal(await send(port, 'GET', `${P}/%FF${B}approve`), 'get invalid');
  } finally {
    server.close();
  }
});

test('AC-SET-01-12 the guard runs before the settlement reader and the routes', () => {
  const chain: ((req: any, res: unknown, next: () => void) => void)[] = [];
  const app = {
    set: () => undefined,
    use: (...a: any[]) => chain.push(a.at(-1)),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as any, 1024);
  const names = chain.map((fn) => fn.name);
  const guard = names.indexOf('settlementPolicyPathGuard');
  assert.ok(guard >= 0 && guard < names.indexOf('settlementPolicyBodyParser'));
  const req = { url: `http://h${P}/%FF${B}approve` };
  chain[guard](req, {}, () => undefined);
  assert.equal(req.url, `${P}/invalid/approve`);
});
