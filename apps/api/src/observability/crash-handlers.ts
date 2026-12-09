import { writeSync } from 'node:fs';
import { formatStructuredLog } from '@shipde/config';

/** Write before exiting, including when stderr is a pipe to the service supervisor. */
export function installCrashHandlers(): void {
  const fatal = (event: string) => {
    try {
      writeSync(2, formatStructuredLog({ service: 'api', level: 'error', message: event }) + '\n');
    } finally {
      process.exit(1);
    }
  };
  process.on('unhandledRejection', () => fatal('unhandledRejection'));
  process.on('uncaughtException', () => fatal('uncaughtException'));
}
