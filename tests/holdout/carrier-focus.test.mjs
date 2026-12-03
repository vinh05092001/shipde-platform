import assert from 'node:assert/strict';
import test from 'node:test';

// Replace `react` for the hook under test with the two hooks it uses. Bun has no
// node:module registerHooks; it swaps a module with bun:test mock.module instead.
async function mockReact(hooks) {
  if (process.versions.bun) {
    const { mock } = await import('bun:test');
    mock.module('react', () => hooks);
    return () => {};
  }
  const { registerHooks } = await import('node:module');
  const url = `data:text/javascript,${encodeURIComponent(
    'export const useRef = globalThis.factoryHoldoutHooks.useRef; ' +
      'export const useEffect = globalThis.factoryHoldoutHooks.useEffect;'
  )}`;
  const registered = registerHooks({
    resolve(specifier, context, nextResolve) {
      return specifier === 'react' ? { url, shortCircuit: true } : nextResolve(specifier, context);
    },
  });
  return () => registered.deregister();
}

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
    useRef: (value) => ({ current: value === null ? dialog : value }),
    useEffect: (fn) => cleanups.push(fn()),
  };
  const restoreReact = await mockReact(globalThis.factoryHoldoutHooks);
  try {
    const { useDialogFocus } = await import(
      '../../apps/web/src/features/carriers/catalog/useDialogFocus.ts'
    );
    useDialogFocus(true, () => cleanups.findLast((fn) => typeof fn === 'function')());
    assert.equal(document.activeElement, dialog, 'focus enters dialog');
    listeners.get('keydown')({ key: 'Escape', preventDefault() {} });
    assert.ok(document.activeElement === opener, 'carrier dialog did not restore opener focus');
  } finally {
    restoreReact();
  }
});
