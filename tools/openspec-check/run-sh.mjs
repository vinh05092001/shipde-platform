// Runs run.sh with a POSIX bash. On Windows, cmd.exe resolves a bare `bash` to
// System32\bash.exe (WSL), which boots the WSL VM or fails without a distro, so
// this launcher uses Git for Windows bash there and never falls back to WSL.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.sh');

function gitBash() {
  const candidates = [];
  // A custom GIT_EXEC_PATH would make `git --exec-path` point at any bash.exe; ask git without it.
  const gitEnv = { ...process.env };
  for (const key of Object.keys(gitEnv)) {
    if (key.toUpperCase() === 'GIT_EXEC_PATH') delete gitEnv[key];
  }
  const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8', env: gitEnv });
  if (execPath.status === 0 && execPath.stdout.trim()) {
    // <git root>/mingw64/libexec/git-core -> <git root>/bin/bash.exe
    candidates.push(path.resolve(execPath.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe'));
  }
  candidates.push(
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
  );
  return candidates.find((candidate) => existsSync(candidate));
}

const bash = process.platform === 'win32' ? gitBash() : 'bash';
if (!bash) {
  console.error(
    'test:specs: Git for Windows bash.exe not found (checked `git --exec-path` and Program Files\\Git\\bin). ' +
      'Install Git for Windows; WSL bash is deliberately not used.'
  );
  process.exit(1);
}
const result = spawnSync(bash, [script], { stdio: 'inherit', env: process.env });
if (result.error) {
  console.error(`test:specs: could not start ${bash}: ${result.error.message}`);
  process.exit(1);
}
if (result.signal) {
  // Re-raise the child's signal so callers see the same status (e.g. 143) as running bash directly.
  process.kill(process.pid, result.signal);
}
process.exit(result.status ?? 1);
