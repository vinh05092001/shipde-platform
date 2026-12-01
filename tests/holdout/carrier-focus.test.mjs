import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

test('carrier dialog returns focus to its connected opener after Escape', async () => {
  const cleanups = [];
  const listeners = new Map();
  const opener = new (class Element {
    isConnected = true;
    focus() {
      globalThis.document.activeElement = this;
    }
  })();
  const dialog = {
    querySelectorAll: () => [],
    focus() {
      globalThis.document.activeElement = this;
    },
  };
  globalThis.HTMLElement = opener.constructor;
  globalThis.document = {
    activeElement: opener,
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.factoryHoldoutHooks = {
    ref: (value) => ({ current: value === null ? dialog : value }),
    effect: (fn) => cleanups.push(fn()),
  };
  const react = `data:text/javascript,${encodeURIComponent(
    'export const useRef = globalThis.factoryHoldoutHooks.ref; ' +
      'export const useEffect = globalThis.factoryHoldoutHooks.effect;'
  )}`;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      return specifier === 'react'
        ? { url: react, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  try {
    const { useDialogFocus } =
      await import('../../apps/web/src/features/carriers/catalog/useDialogFocus.ts');
    useDialogFocus(true, () => cleanups.findLast((fn) => typeof fn === 'function')());
    assert.equal(document.activeElement, dialog, 'focus enters dialog');
    listeners.get('keydown')({ key: 'Escape', preventDefault() {} });
    assert.ok(document.activeElement === opener, 'carrier dialog did not restore opener focus');
  } finally {
    hooks.deregister();
  }
});
