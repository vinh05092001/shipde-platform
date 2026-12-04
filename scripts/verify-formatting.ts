import * as fs from 'fs';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';

export interface FormatCheckResult {
  filePath: string;
  isFormatted: boolean;
  error?: string;
}

const SUPPORTED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.css',
  '.html',
  '.grit',
]);

const EXCLUDED_PATTERNS = [
  /(?:^|[\\/])\.next[\\/]/,
  /(?:^|[\\/])node_modules[\\/]/,
  /(?:^|[\\/])out[\\/]/,
  /(?:^|[\\/])build[\\/]/,
  /(?:^|[\\/])dist[\\/]/,
  /(?:^|[\\/])\.turbo[\\/]/,
  /(?:^|[\\/])coverage[\\/]/,
  /(?:^|[\\/])\.git[\\/]/,
  /(?:^|[\\/])\.gemini[\\/]/,
  /pnpm-lock\.yaml$/,
  /bun\.lock$/,
  /package-lock\.json$/,
  /next-env\.d\.ts$/,
  /\.log$/,
  /\.tmp$/,
  /(?:^|[\\/])\.temp/,
  /\.prisma$/,
  /\.toml$/,
];

export function isFormatterSupported(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');

  for (const pattern of EXCLUDED_PATTERNS) {
    if (pattern.test(normalized)) {
      return false;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(ext);
}

function getSafeDirectoryArgs(cwd: string): string[] {
  const normalizedCwd = path.resolve(cwd).replace(/\\/g, '/');
  const safeDirs = new Set<string>([normalizedCwd]);
  const dotGitPath = path.join(cwd, '.git');
  try {
    if (fs.existsSync(dotGitPath)) {
      const stat = fs.statSync(dotGitPath);
      if (stat.isFile()) {
        const dotGitContent = fs.readFileSync(dotGitPath, 'utf-8');
        const match = dotGitContent.match(/gitdir:\s*(.+)/i);
        if (match && match[1]) {
          const gitDirPath = path.resolve(cwd, match[1].trim()).replace(/\\/g, '/');
          safeDirs.add(gitDirPath);
          const parts = gitDirPath.split('/');
          const worktreesIdx = parts.lastIndexOf('worktrees');
          if (worktreesIdx > 0 && parts[worktreesIdx - 1] === '.git') {
            const parentRepo = parts.slice(0, worktreesIdx - 1).join('/');
            if (parentRepo) safeDirs.add(parentRepo);
          }
        }
      }
    }
  } catch {}

  const args: string[] = [];
  for (const dir of safeDirs) {
    args.push('-c', `safe.directory=${dir}`);
  }
  return args;
}

function execSafeGit(
  args: string[],
  options: { cwd: string; encoding?: BufferEncoding; stdio?: any }
): Buffer | string {
  const safeArgs = getSafeDirectoryArgs(options.cwd);
  return execFileSync('git', [...safeArgs, ...args], options as any);
}

function tryResolveMergeBase(cand: string, rootDir: string): string | null {
  try {
    execSafeGit(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`], {
      cwd: rootDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const mergeBase = (
      execSafeGit(['merge-base', cand, 'HEAD'], {
        cwd: rootDir,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }) as string
    ).trim();

    if (mergeBase) {
      return mergeBase;
    }
  } catch {
    // Cannot resolve candidate
  }
  return null;
}

export function resolveGitBase(baseRefCandidate?: string, rootDir: string = process.cwd()): string {
  const explicitCandidate = baseRefCandidate?.trim() || process.env.BASE_SHA?.trim();

  // 1. If an explicit candidate or BASE_SHA is supplied, it is authoritative and MUST resolve.
  if (explicitCandidate) {
    const resolved = tryResolveMergeBase(explicitCandidate, rootDir);
    if (resolved) {
      return resolved;
    }
    throw new Error(
      `[verify-formatting] Explicitly supplied base '${explicitCandidate}' is invalid or cannot be resolved to a merge-base with HEAD.`
    );
  }

  // 2. Only when NO explicit candidate was provided, try fallback candidates in order.
  const fallbackCandidates: string[] = [];
  if (process.env.GITHUB_BASE_REF?.trim()) {
    fallbackCandidates.push(`origin/${process.env.GITHUB_BASE_REF.trim()}`);
    fallbackCandidates.push(process.env.GITHUB_BASE_REF.trim());
  }
  fallbackCandidates.push('origin/main');
  fallbackCandidates.push('main');
  fallbackCandidates.push('HEAD~1');

  for (const cand of fallbackCandidates) {
    const resolved = tryResolveMergeBase(cand, rootDir);
    if (resolved) {
      return resolved;
    }
  }

  throw new Error(
    `[verify-formatting] Không thể xác định Git merge-base từ các ứng viên fallback: ${fallbackCandidates.join(
      ', '
    )}. Hãy kiểm tra git fetch/checkout.`
  );
}

export function getChangedFiles(baseRef?: string, rootDir: string = process.cwd()): string[] {
  const changedFiles = new Set<string>();

  // 1. Resolve merge base (fails closed if unable to find a valid commit)
  const base = resolveGitBase(baseRef, rootDir);

  // 2. Diff between merge base and HEAD
  try {
    const diffBuffer = execSafeGit(['diff', '--name-only', '-z', '--diff-filter=d', base, 'HEAD'], {
      cwd: rootDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as Buffer;
    const diffOutput = diffBuffer.toString('utf-8');
    for (const f of diffOutput.split('\0')) {
      const trimmed = f.trim();
      if (trimmed) {
        changedFiles.add(trimmed.replace(/\\/g, '/'));
      }
    }
  } catch (err: any) {
    throw new Error(
      `[verify-formatting] Thất bại khi thực thi git diff từ base ${base}: ${err.message}`
    );
  }

  // 3. Uncommitted staged and untracked/modified working tree files
  try {
    const statusBuffer = execSafeGit(['status', '--porcelain', '-z', '-uall'], {
      cwd: rootDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as Buffer;
    const statusOutput = statusBuffer.toString('utf-8');
    const parts = statusOutput.split('\0');
    for (const part of parts) {
      if (part.length > 3) {
        const filePath = part.substring(3).trim();
        if (filePath) {
          changedFiles.add(filePath.replace(/\\/g, '/'));
        }
      }
    }
  } catch (err: any) {
    throw new Error(`[verify-formatting] Thất bại khi thực thi git status: ${err.message}`);
  }

  return Array.from(changedFiles);
}

// Biome is the repository formatter (TASK-AI-269). Its configuration and the
// ignore list that `.prettierignore` used to hold live in biome.json.
// The CLI emits one JSON report line; it is parsed rather than trusted by exit code alone.
const BIOME_BIN = (() => {
  try {
    return require.resolve('@biomejs/biome/bin/biome');
  } catch {
    return '';
  }
})();

interface BiomeVerdict {
  checked: Set<string>;
  failures: Map<string, string | undefined>;
}

function normalizeRel(rootDir: string, filePath: string): string {
  const full = path.isAbsolute(filePath) ? filePath : path.join(rootDir, filePath);
  return path.relative(rootDir, full).replace(/\\/g, '/');
}

function spawnBiome(args: string[], rootDir: string) {
  const result = spawnSync(process.execPath, [BIOME_BIN, 'format', ...args], {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return result;
}

// Runs `biome format` (check mode, never --write) over the files and returns
// which of them Biome processed and which it rejected. A file Biome cannot read
// or parse counts as unformatted, as a Prettier parse failure did. Anything
// unexpected throws, so the caller fails closed with exit code 2.
//
// Two batch runs: the JSON reporter gives the per-file verdicts, and the
// verbose default reporter lists the files Biome processed, which tells an
// ignored path (not processed) from a checked one.
function runBiome(files: string[], rootDir: string): BiomeVerdict {
  if (!BIOME_BIN) throw new Error('@biomejs/biome is not installed; run bun install');
  const rel = files.map((f) => normalizeRel(rootDir, f));
  const common = ['--no-errors-on-unmatched', '--max-diagnostics=none', '--colors=off', ...rel];

  const json = spawnBiome(['--reporter=json', ...common], rootDir);
  const out = json.stdout || '';
  const jsonStart = out.indexOf('{"summary"');
  if (jsonStart < 0) {
    throw new Error(`biome format produced no report (exit ${json.status}): ${json.stderr}`);
  }
  const report = JSON.parse(out.slice(jsonStart).split(/\r?\n/)[0]);
  const failures = new Map<string, string | undefined>();
  for (const d of report.diagnostics || []) {
    if (d.severity !== 'error' && d.severity !== 'fatal') continue;
    const where = d.location?.path ? String(d.location.path) : '';
    if (!where) throw new Error(`biome format error without a file: ${d.category} ${d.message}`);
    const key = normalizeRel(rootDir, where);
    const reason = d.category === 'format' ? undefined : `${d.category}: ${d.message}`;
    if (!failures.has(key) || reason) failures.set(key, reason);
  }
  if (json.status !== 0 && failures.size === 0) {
    throw new Error(`biome format exited ${json.status} without a file diagnostic`);
  }

  const verbose = spawnBiome(['--verbose', ...common], rootDir);
  const text = `${verbose.stdout || ''}\n${verbose.stderr || ''}`;
  const checked = new Set<string>();
  const marker = text.indexOf('Files processed:');
  if (marker >= 0) {
    for (const line of text.slice(marker).split(/\r?\n/).slice(1)) {
      const m = line.match(/^\s*- (.+?)\s*$/);
      if (m) checked.add(normalizeRel(rootDir, m[1]));
      else if (/VERBOSE|Files fixed|Checked \d+ file/.test(line)) break;
    }
  }
  const processed = (report.summary?.changed ?? 0) + (report.summary?.unchanged ?? 0);
  if (checked.size !== processed) {
    throw new Error(
      `biome format processed ${processed} files but listed ${checked.size}; refusing to guess`
    );
  }
  for (const key of failures.keys()) {
    if (!checked.has(key)) throw new Error(`biome format failed on unlisted file ${key}`);
  }
  return { checked, failures };
}

export async function checkFileFormatting(
  filePath: string,
  rootDir: string = process.cwd()
): Promise<FormatCheckResult> {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(rootDir, filePath);
  if (!fs.existsSync(fullPath)) {
    return { filePath, isFormatted: true };
  }
  try {
    const { failures } = runBiome([fullPath], rootDir);
    const key = normalizeRel(rootDir, fullPath);
    if (failures.has(key)) {
      return { filePath, isFormatted: false, error: failures.get(key) };
    }
    return { filePath, isFormatted: true };
  } catch (err: any) {
    return { filePath, isFormatted: false, error: err.message };
  }
}

export async function verifyFormatting(
  targetFiles?: string[],
  rootDir: string = process.cwd(),
  baseRef?: string
): Promise<{
  totalFiles: number;
  unformattedFiles: FormatCheckResult[];
  checkedFiles: string[];
}> {
  const candidates = (targetFiles || getChangedFiles(baseRef, rootDir)).filter(
    (f) => isFormatterSupported(f) && fs.existsSync(path.isAbsolute(f) ? f : path.join(rootDir, f))
  );
  if (candidates.length === 0) {
    return { totalFiles: 0, unformattedFiles: [], checkedFiles: [] };
  }

  // The biome.json ignore list is honoured, and it has to be.
  //
  // It excludes docs/ and scripts/ai/ on the stated grounds that those are
  // governed by the Python and JSON-schema validators instead. `biome format
  // --write` obeys that exclusion and will not reformat them. A check that
  // ignored the list would therefore demand a shape the project's own
  // formatter refuses to produce — an unsatisfiable gate.
  // Batches keep each command line well under the Windows 32K limit.
  const checked = new Set<string>();
  const failures = new Map<string, string | undefined>();
  for (let i = 0; i < candidates.length; i += 200) {
    const batch = runBiome(candidates.slice(i, i + 200), rootDir);
    for (const f of batch.checked) checked.add(f);
    for (const [f, reason] of batch.failures) failures.set(f, reason);
  }
  const filesToCheck = candidates.filter((f) => checked.has(normalizeRel(rootDir, f)));
  const unformattedFiles: FormatCheckResult[] = filesToCheck
    .filter((f) => failures.has(normalizeRel(rootDir, f)))
    .map((f) => ({
      filePath: f,
      isFormatted: false,
      error: failures.get(normalizeRel(rootDir, f)),
    }));

  return {
    totalFiles: filesToCheck.length,
    unformattedFiles,
    checkedFiles: filesToCheck,
  };
}

// CLI entrypoint
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const isNegativeTest = args.includes('--test-negative');

    console.log('================================================================');
    console.log('✨ SHIP DỄ — BỘ KIỂM TOÁN ĐỊNH DẠNG TĂNG TRƯỞNG (INCREMENTAL BIOME CHECK)');
    console.log('================================================================\n');

    if (isNegativeTest) {
      console.log(
        '🧪 Chạy kiểm thử âm tính phát hiện vi phạm định dạng qua toàn bộ luồng enumeration...'
      );
      const tempFixture = path.join(process.cwd(), 'test-negative-formatting-fixture.md');
      const unformattedContent =
        '# Unformatted Header   \n\n\n\n| Col1 | Col2 |\n|---|---|\n| val1 |    val2   |\n\n\n\nconst x  =   1;\n';

      fs.writeFileSync(tempFixture, unformattedContent, 'utf-8');

      let detected = false;
      let errorDetail = '';
      let executionError: any = null;

      try {
        // Exercise full verifyFormatting() without targetFiles to test getChangedFiles + git status enumeration
        const { unformattedFiles, checkedFiles } = await verifyFormatting(undefined, process.cwd());

        const isEnumerated = checkedFiles.some((f) =>
          f.includes('test-negative-formatting-fixture.md')
        );
        const isCaught = unformattedFiles.some((u) =>
          u.filePath.includes('test-negative-formatting-fixture.md')
        );

        if (!isEnumerated) {
          errorDetail =
            'Tệp fixture âm tính không được bộ getChangedFiles() tự động phát hiện qua Git status!';
        } else if (!isCaught) {
          errorDetail = 'Tệp fixture âm tính được liệt kê nhưng không bị bắt lỗi định dạng!';
        } else {
          detected = true;
          errorDetail =
            'Tệp fixture âm tính được tự động phát hiện qua git status và bắt lỗi định dạng thành công.';
        }
      } catch (err: any) {
        executionError = err;
      } finally {
        if (fs.existsSync(tempFixture)) {
          try {
            fs.unlinkSync(tempFixture);
          } catch (cleanupErr: any) {
            console.error(`❌ LỖI XÓA FIXTURE ÂM TÍNH: ${cleanupErr.message}`);
            executionError = cleanupErr;
          }
        }
      }

      if (executionError) {
        console.error(
          `❌ LỖI THỰC THI/CẤU HÌNH TRONG BÀI TEST ÂM TÍNH (exit code 2): ${executionError?.message || executionError}`
        );
        process.exit(2);
      }

      if (detected) {
        console.error(`🚨 VI PHẠM ĐÃ ĐƯỢC BẮT CHÍNH XÁC: ${errorDetail}`);
        console.error(
          '   [AC-FOUND-01-05 Evidence] Đã chứng minh gate thoát mã lỗi non-zero (exit code 1) khi phát hiện tệp có định dạng sai lệch qua toàn bộ luồng enumeration.\n'
        );
        process.exit(1);
      } else {
        console.error(
          `❌ LỖI: Bộ kiểm toán định dạng KHÔNG phát hiện được vi phạm trong bài test âm tính! (${errorDetail})`
        );
        process.exit(2);
      }
    }

    try {
      const { totalFiles, unformattedFiles, checkedFiles } = await verifyFormatting();

      console.log(
        `Đã phát hiện và quét ${totalFiles} tệp tin được Biome hỗ trợ trong phạm vi thay đổi:`
      );
      for (const f of checkedFiles) {
        console.log(` - ${f}`);
      }
      console.log('');

      if (unformattedFiles.length > 0) {
        console.error(
          `❌ PHÁT HIỆN ${unformattedFiles.length} TỆP TIN CHƯA ĐẠT CHUẨN ĐỊNH DẠNG BIOME:`
        );
        for (const u of unformattedFiles) {
          console.error(` - ${u.filePath}${u.error ? ` (Lỗi: ${u.error})` : ''}`);
        }
        console.error(
          '\nChạy "bun run biome format --write <file>" để sửa định dạng các tệp trên.'
        );
        process.exit(1);
      }

      console.log(
        `✅ Hoàn tất: Tất cả ${totalFiles} tệp tin thay đổi tuân thủ 100% chuẩn định dạng Biome (tôn trọng danh sách bỏ qua trong biome.json).\n`
      );
      process.exit(0);
    } catch (err: any) {
      console.error(`❌ LỖI HỆ THỐNG / THỰC THI (exit code 2): ${err.message || err}`);
      process.exit(2);
    }
  })();
}
