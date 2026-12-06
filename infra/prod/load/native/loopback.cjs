'use strict';

// Copied into the owned scratch directory before either app entry point runs.
const net = require('node:net');
const port = Number(process.env.SHIPDE_LB_PORT);
const loopback = '127.0.0.1';
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Missing approved app listener port');
}

// main.ts also tries process.loadEnvFile explicitly after the runtime's preload.
Object.defineProperty(process, 'loadEnvFile', { value: undefined });
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function listenOnLoopback(first, ...rest) {
  const callback = rest.find((argument) => typeof argument === 'function');
  if (typeof first === 'number' && first === port) {
    return Reflect.apply(listen, this, [{ port, host: loopback, exclusive: true }, callback]);
  }
  if (
    first &&
    typeof first === 'object' &&
    first.port === port &&
    !('path' in first) &&
    !('fd' in first) &&
    !('handle' in first)
  ) {
    return Reflect.apply(listen, this, [{ port, host: loopback, exclusive: true }, callback]);
  }
  throw new Error('App requested an unapproved listener');
};
