'use client';

import { useEffect, useRef } from 'react';
import { Check, MapPin, Truck } from 'lucide-react';
import type { AuthBrandSceneHandle } from './mountAuthBrandScene';

type NetworkInformationLike = { saveData?: boolean };

/**
 * Budget gate for the live scene. Anything that fails keeps the static webp poster,
 * and three.js is never downloaded.
 */
function sceneAllowed(): boolean {
  if (!window.matchMedia('(min-width: 1024px)').matches) return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  const nav = navigator as Navigator & { connection?: NetworkInformationLike };
  if (nav.connection?.saveData === true) return false;
  const cores = nav.hardwareConcurrency;
  if (typeof cores === 'number' && cores > 0 && cores < 4) return false;
  return typeof window.WebGL2RenderingContext === 'function';
}

/** Runs after first paint: on idle when the browser supports it, else after a short timeout. */
function afterIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: 2500 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 1200);
  return () => window.clearTimeout(id);
}

export function AuthBrandScene() {
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = stage.current;
    if (!host) return undefined;

    const desktop = window.matchMedia('(min-width: 1024px)');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let cancelPending: (() => void) | undefined;
    let unmount: (() => void) | undefined;
    let revision = 0;

    function teardown() {
      cancelPending?.();
      cancelPending = undefined;
      unmount?.();
      unmount = undefined;
    }

    function showStatic() {
      teardown();
      if (host) host.dataset.scene = 'static';
    }

    function start() {
      showStatic();
      const request = ++revision;
      if (!host || !sceneAllowed()) return;

      cancelPending = afterIdle(() => {
        cancelPending = undefined;
        if (request !== revision) return;
        // A fresh canvas per mount: a context lost on dispose cannot be reused.
        const canvas = document.createElement('canvas');
        canvas.className = 'auth-brand-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
        if (!context) return; // No WebGL: stay static and skip the three.js download.
        host.prepend(canvas); // under the route chips

        let handle: AuthBrandSceneHandle | undefined;
        let visible = document.visibilityState === 'visible';
        let onScreen = true;
        const sync = () => handle?.setActive(visible && onScreen);
        const onVisibility = () => {
          visible = document.visibilityState === 'visible';
          sync();
        };
        const io = new IntersectionObserver(([entry]) => {
          onScreen = Boolean(entry?.isIntersecting);
          sync();
        });
        const onContextLost = () => showStatic();

        unmount = () => {
          io.disconnect();
          document.removeEventListener('visibilitychange', onVisibility);
          canvas.removeEventListener('webglcontextlost', onContextLost);
          handle?.dispose();
          handle = undefined;
          canvas.remove();
        };

        void import('./mountAuthBrandScene')
          .then(({ mountAuthBrandScene }) => {
            if (request !== revision) return;
            handle = mountAuthBrandScene(canvas, context, host, () => {
              if (request === revision) host.dataset.scene = 'live';
            });
            canvas.addEventListener('webglcontextlost', onContextLost);
            document.addEventListener('visibilitychange', onVisibility);
            io.observe(host);
            sync();
          })
          .catch(() => {
            if (request === revision) showStatic();
          });
      });
    }

    start();
    desktop.addEventListener('change', start);
    reduced.addEventListener('change', start);
    return () => {
      revision++;
      teardown();
      desktop.removeEventListener('change', start);
      reduced.removeEventListener('change', start);
    };
  }, []);

  return (
    <div ref={stage} data-scene="static" className="auth-brand-stage relative isolate">
      <div className="auth-brand-poster" aria-hidden="true" />
      <ol className="pointer-events-none" aria-label="Minh họa hành trình giao hàng">
        <li className="auth-route-stop auth-route-pickup">
          <MapPin aria-hidden="true" />
          Đã lấy hàng
        </li>
        <li className="auth-route-stop auth-route-transit">
          <Truck aria-hidden="true" />
          Đang vận chuyển
        </li>
        <li className="auth-route-stop auth-route-delivered">
          <Check aria-hidden="true" />
          Đã giao hàng
        </li>
      </ol>
    </div>
  );
}
