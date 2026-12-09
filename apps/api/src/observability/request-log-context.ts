import { randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { formatStructuredLog } from '@shipde/config';
import type { Request } from 'express';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function logCorrelation(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

// A non-UUID client ID can contain PII. Reuse its safe replacement within this request.
const requestIds = new WeakMap<Request, string>();

export function requestLogContext(req: Request & { merchantId?: string }, id: string) {
  let correlationId = requestIds.get(req);
  if (!correlationId) {
    correlationId = logCorrelation(id);
    requestIds.set(req, correlationId);
  }
  const template: unknown = req.route?.path;
  return {
    correlationId,
    route: typeof template === 'string' && template.length ? template : 'unmatched',
    merchantId: req.merchantId ?? undefined,
  };
}

/** Keep API source locations while dropping exception messages and frame arguments. */
function errorFrames(error: Error): string[] {
  const root = resolve(__dirname, '..') + sep;
  // A multiline error message may itself contain apparent "at" lines.
  const header = `${error.name}: ${error.message}`;
  const stack = error.stack;
  if (!stack?.startsWith(header + '\n')) return [];
  return stack
    .slice(header.length)
    .split('\n')
    .flatMap((frame) => {
      if (!frame.trimStart().startsWith('at ')) return [];
      const start = frame.lastIndexOf(root);
      if (start < 0) return [];
      const location = frame
        .slice(start + root.length)
        .replace(/\)$/, '')
        .replace(/\\/g, '/');
      return /^[\w./-]+\.[cm]?[jt]s:\d+:\d+$/.test(location) ? [location] : [];
    })
    .slice(0, 10);
}

export function logServerError(
  req: Request,
  id: string,
  status: number,
  message: string,
  exception: unknown
) {
  const { correlationId, ...context } = requestLogContext(req, id);
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message,
      correlationId,
      metadata: {
        ...context,
        status,
        error: exception instanceof Error ? exception.constructor.name : typeof exception,
        stack: exception instanceof Error ? errorFrames(exception) : undefined,
      },
    })
  );
}
