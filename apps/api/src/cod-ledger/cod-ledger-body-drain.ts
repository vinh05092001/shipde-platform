import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The ledger and its dashboard (FEAT-DASH-04) as Express matches them: case-insensitive, optional
 * trailing slash.
 */
const LEDGER_PATH = /^\/api\/v1\/cod-ledger(?:\/dashboard)?\/?$/i;

type DrainRequest = IncomingMessage & { path?: string };

/**
 * FEAT-COD-01 D8: the ledger is a GET without a body. Any body sent anyway is discarded unread
 * (streamed away, never buffered or parsed), so the global JSON parser, which skips a finished
 * request, can never answer a malformed, oversized or wrongly encoded body with a non-canonical
 * 400/413/415. Register it in `applyBodyParsers` before the global JSON parser.
 */
export function registerCodLedgerBodyDrain(app: { use: (...args: any[]) => unknown }): void {
  app.use(function codLedgerBodyDrain(req: DrainRequest, _res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip the drain.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!LEDGER_PATH.test(pathname) || req.readableEnded) return next();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      next();
    };
    req.on('end', finish);
    req.on('error', finish);
    req.resume();
  });
}
