<#
  Factory AGY worker. Runs as one agyNN Windows user from the scheduled task
  \ShipDe\ShipDe-Factory-agyNN (registered by deploy-agy-pool.ps1).

  The launcher holds an exclusive claim <Root>\<Name>\claim\ naming one jobId.
  This worker reads <Root>\<Name>\jobs\<jobId>\job.json, runs AGY inside a
  Windows Job Object (job-host.ps1, deployed next to this script) with the
  prompt on stdin, and writes jobs\<jobId>\result.json atomically. The result
  carries the jobId, the attempt and the Job Object host's activeAfter (null
  when no Job Object ran). The launcher combines this receipt with the task's
  Ready state before it releases the mailbox claim.

  It never reads credentials and never runs a job outside the work root the
  scheduled task names, checked with no reparse point on the way.
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^agy(?:0[1-79]|10)$')][string]$Name,
  [string]$Root = (Join-Path $env:ProgramData 'ShipDeFactoryPilot'),
  [Parameter(Mandatory)][string]$WorkRoot,
  [string]$AgyExe = 'C:\Tools\agy\agy.exe',
  [string]$JobHost,
  # Tests only: arguments placed before the AGY arguments (for a stand-in executable).
  [string[]]$AgyPrefix = @()
)
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 sets PSScriptRoot after binding -File parameters.
if (-not $JobHost) { $JobHost = Join-Path $PSScriptRoot 'job-host.ps1' }
$box = Join-Path $Root $Name
$utf8 = New-Object Text.UTF8Encoding($false)

function Read-JsonOrNull([string]$file) {
  try { return Get-Content -LiteralPath $file -Raw | ConvertFrom-Json } catch { return $null }
}

$claim = Read-JsonOrNull (Join-Path $box 'claim\claim.json')
$jobId = [string]$claim.jobId
if ($jobId -notmatch '^[0-9a-f]{32}$') { exit 2 } # No claim: nothing to answer.
$jobDir = Join-Path $box (Join-Path 'jobs' $jobId)
$resultFile = Join-Path $jobDir 'result.json'
if (Test-Path -LiteralPath $resultFile) { exit 3 } # Never run a job twice or overwrite its answer.

function Write-Result([hashtable]$record) {
  $record.jobId = $jobId
  $record.finishedAt = [DateTimeOffset]::UtcNow.ToString('o')
  $tmp = Join-Path $jobDir ('result.json.' + [guid]::NewGuid().ToString('N') + '.tmp')
  [IO.File]::WriteAllText($tmp, ($record | ConvertTo-Json -Compress -Depth 4), $utf8)
  Move-Item -LiteralPath $tmp -Destination $resultFile
}

# The real path of a directory and whether every step to it is a plain directory.
function Resolve-PlainDirectory([string]$path) {
  try {
    $item = Get-Item -LiteralPath $path -Force
    if (-not $item.PSIsContainer) { return $null }
    for ($d = $item; $d; $d = $d.Parent) {
      if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $null }
    }
    return $item.FullName.TrimEnd('\')
  } catch { return $null }
}

$job = Read-JsonOrNull (Join-Path $jobDir 'job.json')
$timeout = 0
$attempt = 0
$model = [string]$job.model
$work = Resolve-PlainDirectory $WorkRoot
$cwd = if ($job) { Resolve-PlainDirectory ([string]$job.cwd) } else { $null }
$valid = $job -and [string]$job.jobId -eq $jobId -and
  ([int]::TryParse([string]$job.timeoutSec, [ref]$timeout)) -and $timeout -ge 1 -and $timeout -le 14400 -and
  ([int]::TryParse([string]$job.attempt, [ref]$attempt)) -and $attempt -ge 1 -and
  $work -and $cwd -and ($cwd -eq $work -or $cwd.StartsWith($work + '\', [StringComparison]::OrdinalIgnoreCase)) -and
  ($job.prompt -is [string]) -and $job.prompt.Length -gt 0 -and
  ($model -eq '' -or $model -match '^[A-Za-z0-9._-]{1,64}$')
if (-not $valid) {
  Write-Result @{ attempt = $attempt; state = 'invalid'; exitCode = $null; timedOut = $false; activeAfter = $null }
  exit 2
}

# Each job is a fresh task: AGY keeps an implicit cross-session memory per account
# (operator-approved clearing, 2026-11-03). Login lives elsewhere and is not touched.
$implicit = Join-Path $env:USERPROFILE '.gemini\antigravity-cli\implicit'
if (Test-Path -LiteralPath $implicit) {
  Get-ChildItem -LiteralPath $implicit -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

$promptFile = Join-Path $jobDir 'prompt.txt'
$message = @{ event = 'user'; message = @{ content = [string]$job.prompt } }
[IO.File]::WriteAllText($promptFile, (($message | ConvertTo-Json -Compress) + "`n"), $utf8)
$quote = { param($a) '"' + ([string]$a -replace '"', '\"') + '"' }
# Send one turn over stdin, keeping the prompt out of the command line.
$agyArgs = @($AgyPrefix) + @('--mode', 'accept-edits',
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--print-timeout', "$($timeout)s")
if ($model) { $agyArgs += @('--model', $model) }
$receiptFile = Join-Path $jobDir 'receipt.json'
$spec = [ordered]@{
  fileName = $AgyExe
  arguments = (($agyArgs | ForEach-Object { & $quote $_ }) -join ' ')
  cwd = $cwd
  timeoutMs = $timeout * 1000
  parentPid = 0
  startedPath = (Join-Path $jobDir 'started.json')
  receiptPath = $receiptFile
}
$specFile = Join-Path $jobDir 'spec.json'
[IO.File]::WriteAllText($specFile, ($spec | ConvertTo-Json -Compress), $utf8)
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$started = [DateTimeOffset]::UtcNow.ToString('o')
# The Job Object host gives AGY this process's redirected stdin (the prompt) and stdout.
$p = Start-Process -FilePath $powershell -Wait -PassThru -NoNewWindow `
  -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (& $quote $JobHost), '-Spec', (& $quote $specFile)) `
  -RedirectStandardInput $promptFile -RedirectStandardOutput (Join-Path $jobDir 'out.json') `
  -RedirectStandardError (Join-Path $jobDir 'err.txt')
Remove-Item -LiteralPath $promptFile -Force -ErrorAction SilentlyContinue
$receipt = Read-JsonOrNull $receiptFile
$stopped = $receipt -and $receipt.activeAfter -is [int] -and $receipt.activeAfter -eq 0 -and -not $receipt.error
$state = if (-not $stopped) { 'stop-unproven' } elseif ($receipt.timedOut) { 'timeout' } elseif ($receipt.exitCode -eq 0) { 'ok' } else { 'error' }
Write-Result @{
  attempt = $attempt
  state = $state
  exitCode = $(if ($receipt) { $receipt.exitCode } else { $null })
  timedOut = [bool]$receipt.timedOut
  activeAfter = $(if ($receipt) { $receipt.activeAfter } else { $null })
  hostExit = $p.ExitCode
  startedAt = $started
  user = $env:USERNAME
}
exit 0
