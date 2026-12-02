import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { MAX_DATASET_BYTES, ReferenceDatasetError } from './reference-dataset';
import { activateReferenceVersion, importReferenceDataset } from './reference-import';

/**
 * Operator CLI for FEAT-ADR-01 Slice A3. Reads a local file only; never downloads.
 *   import   --file PATH --sha256 HEX --source REPO@REF --dataset-version VER --importer WHO
 *   activate --label LABEL
 * Prints one JSON line. Exit code 0 on success, 1 on a rejected dataset or any failure.
 */
const USAGE =
  'usage: reference-cli import --file PATH --sha256 HEX --source SRC --dataset-version VER --importer WHO | activate --label LABEL';

const OWN_MESSAGES = new Set([USAGE, 'REFERENCE_VERSION_NOT_FOUND']);

export function parseArgs(argv: readonly string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined || args.has(key.slice(2))) {
      throw new Error(USAGE);
    }
    args.set(key.slice(2), value);
  }
  return args;
}

/**
 * Reads at most MAX_DATASET_BYTES: an oversized file is TOO_LARGE before its content is read,
 * and a file that grows after the size check still stops one byte past the cap.
 */
export function readDatasetFile(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    if (fstatSync(fd).size > MAX_DATASET_BYTES) throw new ReferenceDatasetError('TOO_LARGE');
    const buffer = Buffer.alloc(MAX_DATASET_BYTES + 1);
    let length = 0;
    for (let read = -1; read !== 0 && length < buffer.length; length += read) {
      read = readSync(fd, buffer, length, buffer.length - length, null);
    }
    if (length > MAX_DATASET_BYTES) throw new ReferenceDatasetError('TOO_LARGE');
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function required(args: Map<string, string>, keys: readonly string[]): string[] {
  if (args.size !== keys.length || keys.some((key) => !args.has(key))) throw new Error(USAGE);
  return keys.map((key) => args.get(key) as string);
}

export async function runReferenceCli(
  argv: readonly string[],
  prisma: PrismaClient
): Promise<object> {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  if (command === 'import') {
    const [file, sha256, source, datasetVersion, importer] = required(args, [
      'file',
      'sha256',
      'source',
      'dataset-version',
      'importer',
    ]);
    const bytes = readDatasetFile(file);
    return importReferenceDataset(prisma, bytes, {
      expectedSha256: sha256,
      source,
      datasetVersion,
      importer,
    });
  }
  if (command === 'activate') {
    const [label] = required(args, ['label']);
    return activateReferenceVersion(prisma, label);
  }
  throw new Error(USAGE);
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    console.log(JSON.stringify(await runReferenceCli(process.argv.slice(2), prisma)));
  } catch (error) {
    const reason =
      error instanceof ReferenceDatasetError
        ? { code: error.code, at: error.at }
        : error instanceof Error && OWN_MESSAGES.has(error.message)
          ? { code: error.message }
          : // Driver messages may carry connection details: report only the error class.
            { code: 'FAILED', error: error instanceof Error ? error.constructor.name : 'unknown' };
    console.error(JSON.stringify({ status: 'REJECTED', ...reason }));
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (
  process.argv[1]?.endsWith('reference-cli.ts') ||
  process.argv[1]?.endsWith('reference-cli.js')
) {
  void main();
}
