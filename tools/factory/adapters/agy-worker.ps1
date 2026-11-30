<#
  Factory AGY worker. Runs as one agyNN Windows user from the scheduled task
  \ShipDe\ShipDe-Factory-agyNN (registered by deploy-agy-pool.ps1). It reads one
  job from <Root>\<Name>\job.json, runs AGY with the prompt on stdin, and writes
  <Root>\<Name>\result.json atomically with the job's id.

  It never reads credentials: AGY signs in from this user's Credential Manager.
  It never runs a job that is malformed, and it never reuses a result: the
  result always carries the jobId it ran.
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^agy0[1-7]$')][string]$Name,
  [string]$Root = (Join-Path $env:ProgramData 'ShipDeFactoryPilot'),
  [string]$AgyExe = 'C:\Tools\agy\agy.exe',
  # Tests only: arguments placed before the AGY arguments (for a stand-in executable).
  [string[]]$AgyPrefix = @(),
  # Seconds past the job timeout before the worker stops AGY itself.
  [ValidateRange(0, 600)][int]$GraceSec = 30
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $Root $Name
$utf8 = New-Object Text.UTF8Encoding($false)

function Write-Result([hashtable]$record) {
  $record.finishedAt = [DateTimeOffset]::UtcNow.ToString('o')
  $tmp = Join-Path $dir ('result.json.' + [guid]::NewGuid().ToString('N') + '.tmp')
  [IO.File]::WriteAllText($tmp, ($record | ConvertTo-Json -Compress), $utf8)
  Move-Item -LiteralPath $tmp -Destination (Join-Path $dir 'result.json') -Force
}

$job = $null
try { $job = Get-Content -LiteralPath (Join-Path $dir 'job.json') -Raw | ConvertFrom-Json } catch { }
$jobId = [string]$job.jobId
if (-not $job -or $jobId -notmatch '^[0-9a-f]{32}$') {
  # Without a valid id there is nobody to answer; leave no result that could be mistaken for one.
  exit 2
}
$timeout = 0
$cwd = [string]$job.cwd
$model = [string]$job.model
$valid = ([int]::TryParse([string]$job.timeoutSec, [ref]$timeout)) -and $timeout -ge 1 -and $timeout -le 14400 -and
  [IO.Path]::IsPathRooted($cwd) -and (Test-Path -LiteralPath $cwd -PathType Container) -and
  ($job.prompt -is [string]) -and $job.prompt.Length -gt 0 -and
  ($model -eq '' -or $model -match '^[A-Za-z0-9._-]{1,64}$')
if (-not $valid) {
  Write-Result @{ jobId = $jobId; state = 'invalid'; exitCode = $null; timedOut = $false }
  exit 2
}

# Each job is a fresh task: AGY keeps an implicit cross-session memory per account
# (operator-approved clearing, 2026-11-03). Login lives elsewhere and is not touched.
$implicit = Join-Path $env:USERPROFILE '.gemini\antigravity-cli\implicit'
if (Test-Path -LiteralPath $implicit) {
  Get-ChildItem -LiteralPath $implicit -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

$promptFile = Join-Path $dir 'prompt.txt'
[IO.File]::WriteAllText($promptFile, [string]$job.prompt, $utf8)
$agyArgs = @($AgyPrefix) + @('--input-format', 'text', '--output-format', 'json', '--print-timeout', "$($timeout)s",
  '--dangerously-skip-permissions')
if ($model) { $agyArgs += @('--model', $model) }
$started = [DateTimeOffset]::UtcNow.ToString('o')
$p = Start-Process -FilePath $AgyExe -ArgumentList $agyArgs -WorkingDirectory $cwd -NoNewWindow -PassThru `
  -RedirectStandardInput $promptFile -RedirectStandardOutput (Join-Path $dir 'out.json') `
  -RedirectStandardError (Join-Path $dir 'err.txt')
# Windows PowerShell only keeps the exit code if the handle is opened while the process runs.
$null = $p.Handle
$timedOut = -not $p.WaitForExit($timeout * 1000 + $GraceSec * 1000)
if ($timedOut) {
  # The whole tree goes: AGY can leave child processes behind.
  & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $p.Id /T /F | Out-Null
  [void]$p.WaitForExit(10000)
}
Remove-Item -LiteralPath $promptFile -Force -ErrorAction SilentlyContinue
$exit = if ($timedOut) { $null } else { $p.ExitCode }
$state = if ($timedOut) { 'timeout' } elseif ($exit -eq 0) { 'ok' } else { 'error' }
Write-Result @{ jobId = $jobId; state = $state; exitCode = $exit; timedOut = $timedOut; startedAt = $started; user = $env:USERNAME }
exit 0
