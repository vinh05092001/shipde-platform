// A runner process that a restart test kills mid-run.
// argv[2] is a JSON file with { repoRoot, slotRoot, item, adapters, catalog, protectedPatterns }.
import fs from 'node:fs';
import { runItem } from '../runner.mjs';

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
await runItem({ ...spec, workdir: spec.repoRoot });
