'use strict';
const os = require('os');

// Bun exposes os.tmpdir as an accessor property, and node:test's mock.method only
// replaces data properties ("The argument 'methodName' must be a method"). Turn it into
// a data property for this test, mock it, and put the original descriptor back after.
function mockTmpdir(t, implementation) {
  const descriptor = Object.getOwnPropertyDescriptor(os, 'tmpdir');
  if (descriptor && typeof descriptor.get === 'function') {
    Object.defineProperty(os, 'tmpdir', {
      value: os.tmpdir,
      writable: true,
      configurable: true,
      enumerable: descriptor.enumerable,
    });
    t.after(() => Object.defineProperty(os, 'tmpdir', descriptor));
  }
  return t.mock.method(os, 'tmpdir', implementation);
}

module.exports = { mockTmpdir };
