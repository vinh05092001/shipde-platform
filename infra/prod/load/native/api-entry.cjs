'use strict';

const { createRequire } = require('node:module');
const { isAbsolute } = require('node:path');

const entry = process.env.SHIPDE_LB_APP_ENTRY;
const port = Number(process.env.SHIPDE_LB_PORT);
if (!entry || !isAbsolute(entry) || !Number.isInteger(port)) {
  throw new Error('Missing approved Nest entry or listener port');
}

require('./loopback.cjs');

const appRequire = createRequire(entry);
const { NestApplication } = appRequire('@nestjs/core');
const listen = NestApplication.prototype.listen;
if (typeof listen !== 'function') {
  throw new Error('Expected a Nest application listener');
}
NestApplication.prototype.listen = function listenOnLoopback(requested, ...args) {
  if (requested !== port || args.length !== 0) {
    throw new Error('App requested an unapproved listener');
  }
  if (process.env.SHIPDE_LB_POOL_CASE) {
    const { PrismaService } = appRequire('./prisma/prisma.service.js');
    require('./pool-probe.cjs').attach(this.get(PrismaService));
  }
  return Reflect.apply(listen, this, [requested, '127.0.0.1']);
};
