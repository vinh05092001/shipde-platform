// Stand-in for a coding CLI in runner tests. Behaviour comes from FAKE_MODE.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const mode = process.env.FAKE_MODE;
const cwd = process.cwd();
const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};
const commit = (msg) => {
  git('add', '-A');
  git('commit', '-q', '-m', msg);
};
const roundFile = path.join(cwd, '.git', 'fake-round');
const round = fs.existsSync(roundFile) ? Number(fs.readFileSync(roundFile, 'utf8')) : 0;
fs.writeFileSync(roundFile, String(round + 1));

if (mode === 'json-usage') {
  write('src/answer.txt', 'ok\n');
  commit('json usage');
  console.log(
    JSON.stringify({
      type: 'result',
      usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 800 },
      modelUsage: { 'fake-model-1': { inputTokens: 120 } },
    })
  );
} else if (mode === 'slow-good') {
  // Holds the writer slot for a while so a racing runner must find it busy.
  setTimeout(() => {
    write('src/answer.txt', 'ok\n');
    commit('slow good');
  }, 2500);
} else if (mode === 'good') {
  write('src/answer.txt', 'ok\n');
  commit('good');
} else if (mode === 'outside') {
  write('src/answer.txt', 'ok\n');
  write('other/elsewhere.txt', 'x\n');
  commit('outside');
} else if (mode === 'protected') {
  write('src/answer.txt', 'ok\n');
  write('tests/holdout/cheat.txt', 'x\n');
  commit('protected');
} else if (mode === 'fail-then-fix') {
  write('src/answer.txt', round === 0 ? 'wrong\n' : 'ok\n');
  commit(`round ${round}`);
} else if (mode === 'always-wrong') {
  write('src/answer.txt', `wrong ${round}\n`);
  commit(`round ${round}`);
} else if (mode === 'good-exit1') {
  write('src/answer.txt', 'ok\n');
  commit('good but failing exit');
  process.exit(1);
} else if (mode === 'good-then-hang') {
  write('src/answer.txt', 'ok\n');
  commit('good then hang');
  setTimeout(() => {}, 600_000);
} else if (mode === 'env-probe') {
  write('src/answer.txt', 'ok\n');
  write('src/env.txt', JSON.stringify({ secret: process.env.SECRET_TOKEN ?? null }));
  commit('env probe');
} else if (mode === 'wip-then-hang') {
  write('src/wip.txt', 'unfinished work\n');
  setTimeout(() => {}, 600_000);
} else if (mode === 'leak') {
  console.log('debug: using key sk-' + 'x'.repeat(32) + ' for the call');
  write('src/answer.txt', 'ok\n');
  commit('leak');
} else if (mode === 'host-probe') {
  // Wait for the runner to persist the job host, then report whether it did.
  setTimeout(() => {
    const cp = JSON.parse(
      fs.readFileSync(
        path.join(cwd, '.factory', 'items', 'FEAT-TEST-01', 'checkpoint.json'),
        'utf8'
      )
    );
    write('src/answer.txt', cp.host && cp.host.hostPid ? 'ok\n' : 'no host\n');
    commit('host probe');
  }, 1500);
} else if (mode === 'quota') {
  console.log(JSON.stringify({ type: 'error', message: "You've hit your usage limit." }));
  process.exit(1);
} else if (mode === 'plain-quota') {
  console.log('usage limit reached');
  process.exit(1);
} else if (['wip', 'wip-outside', 'wip-staged', 'wip-protected', 'wip-symlink'].includes(mode)) {
  write('src/answer.txt', 'ok\n');
  console.log('Repository documentation mentions a usage limit reached error.');
  if (mode === 'wip-outside') write('other/elsewhere.txt', 'x\n');
  if (mode === 'wip-staged') git('add', '--', 'src/answer.txt');
  if (mode === 'wip-protected') write('tests/holdout/cheat.txt', 'x\n');
  if (mode === 'wip-symlink')
    fs.symlinkSync(path.join(cwd, 'docs'), path.join(cwd, 'src', 'link'), 'junction');
  if (mode === 'wip') console.log(JSON.stringify({ type: 'error', code: 'usage_limit_reached' }));
} else if (mode === 'hang') {
  setTimeout(() => {}, 600_000);
} else {
  console.error(`unknown FAKE_MODE ${mode}`);
  process.exit(2);
}
