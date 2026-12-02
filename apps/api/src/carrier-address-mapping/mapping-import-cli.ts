import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { importMappingSnapshot, type ImportOutcome } from './mapping-import';
import { MAX_SNAPSHOT_BYTES, MappingSnapshotError } from './mapping-snapshot';

/**
 * Operator CLI for FEAT-ADR-02 Slice A2. Reads a local file only; never downloads.
 *   import --file PATH --sha256 HEX --source SRC
 * Prints one JSON line with codes, counts and the new version id only, never file content.
 * Exit code 0 on success, 1 on a rejected snapshot or any failure, including disconnecting;
 * a failed disconnect is a field on that one record, never a second line.
 */
const USAGE = 'usage: mapping-import-cli import --file PATH --sha256 HEX --source SRC';
const KEYS = ['file', 'sha256', 'source'] as const;

export function parseArgs(argv: readonly string[]): Record<(typeof KEYS)[number], string> {
  const [command, ...rest] = argv;
  const args = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (!key?.startsWith('--') || value === undefined || args.has(key.slice(2))) {
      throw new Error(USAGE);
    }
    args.set(key.slice(2), value);
  }
  if (command !== 'import' || args.size !== KEYS.length || KEYS.some((key) => !args.has(key))) {
    throw new Error(USAGE);
  }
  return {
    file: args.get('file') as string,
    sha256: args.get('sha256') as string,
    source: args.get('source') as string,
  };
}

/**
 * Reads at most MAX_SNAPSHOT_BYTES: an oversized file is TOO_LARGE before its content is read,
 * and a file that grows after the size check still stops one byte past the cap.
 */
export function readSnapshotFile(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    if (fstatSync(fd).size > MAX_SNAPSHOT_BYTES) throw new MappingSnapshotError('TOO_LARGE');
    const buffer = Buffer.alloc(MAX_SNAPSHOT_BYTES + 1);
    let length = 0;
    for (let read = -1; read !== 0 && length < buffer.length; length += read) {
      read = readSync(fd, buffer, length, buffer.length - length, null);
    }
    if (length > MAX_SNAPSHOT_BYTES) throw new MappingSnapshotError('TOO_LARGE');
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export async function runMappingImportCli(
  argv: readonly string[],
  prisma: PrismaClient
): Promise<ImportOutcome> {
  const args = parseArgs(argv);
  return importMappingSnapshot(prisma, readSnapshotFile(args.file), {
    source: args.source,
    expectedSha256: args.sha256,
  });
}

/** The outcome without the version label or superseded label, which are snapshot content. */
export function describeOutcome(outcome: ImportOutcome): Record<string, string | number | boolean> {
  return {
    status: outcome.status,
    versionId: outcome.versionId,
    entryCount: outcome.entryCount,
    superseded: outcome.superseded !== null,
  };
}

/** Rejections name the code and position only; driver messages may carry connection details. */
export function describeFailure(error: unknown): Record<string, string | null> {
  if (error instanceof MappingSnapshotError) return { code: error.code, at: error.at };
  if (error instanceof Error && error.message === USAGE) return { code: 'USAGE', usage: USAGE };
  return { code: 'FAILED', error: error instanceof Error ? error.constructor.name : 'unknown' };
}

export interface CliOutput {
  log: (line: string) => void;
  error: (line: string) => void;
}

type CliClient = Pick<PrismaClient, '$disconnect'>;

/**
 * Runs one import, disconnects, then prints exactly one JSON object and returns the exit code.
 * A failed disconnect adds `disconnect: "FAILED"` and its class name to the import record
 * (IMPORTED, UNCHANGED or REJECTED) and exits 1; the import itself is never re-reported.
 */
export async function runCli(
  argv: readonly string[],
  prisma: CliClient,
  out: CliOutput = { log: console.log, error: console.error }
): Promise<number> {
  let record: Record<string, string | number | boolean | null>;
  let exitCode = 0;
  try {
    record = describeOutcome(await runMappingImportCli(argv, prisma as PrismaClient));
  } catch (error) {
    record = { status: 'REJECTED', ...describeFailure(error) };
    exitCode = 1;
  }
  try {
    await prisma.$disconnect();
  } catch (error) {
    // A failed engine start rejects again here; its message may carry connection details.
    record.disconnect = 'FAILED';
    record.disconnectError = error instanceof Error ? error.constructor.name : 'unknown';
    exitCode = 1;
  }
  (exitCode === 0 ? out.log : out.error)(JSON.stringify(record));
  return exitCode;
}

async function main(): Promise<void> {
  process.exitCode = await runCli(process.argv.slice(2), new PrismaClient());
}

if (/mapping-import-cli\.[jt]s$/.test(process.argv[1] ?? '')) {
  void main();
}
