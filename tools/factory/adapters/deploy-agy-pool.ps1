<#
  One-time setup of the factory AGY pool. The operator runs it in an elevated
  PowerShell; no agent runs it. For each agy01..agy07 it asks for that user's
  Windows password (used only to register the task, never written anywhere).

  - Copies agy-worker.ps1 and job-host.ps1 to %ProgramData%\ShipDeFactoryPilot\bin, a folder
    only SYSTEM and Administrators can change (Users may read and run).
  - Registers \ShipDe\ShipDe-Factory-agyNN to run that copy as agyNN. The task
    only runs jobs inside -WorkRoot, an existing plain directory the operator
    names. This script does not change that directory's permissions.
  - Leaves the legacy \ShipDe\ShipDe-agyNN tasks, C:\Tools\agy-pool and
    C:\Tools\agy-runs untouched, and prints what to fix there.
#>
param(
  [Parameter(Mandatory)][string]$WorkRoot,
  [string[]]$Users = @('agy01', 'agy02', 'agy03', 'agy04', 'agy05', 'agy06', 'agy07')
)
$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this in an elevated PowerShell.' }

if (-not [IO.Path]::IsPathRooted($WorkRoot)) { throw 'WorkRoot must be an absolute path.' }
$work = Get-Item -LiteralPath $WorkRoot -Force
if (-not $work.PSIsContainer) { throw 'WorkRoot must be a directory.' }
for ($d = $work; $d; $d = $d.Parent) {
  if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'WorkRoot must not pass through a link.' }
}
$workPath = $work.FullName.TrimEnd('\')
# A drive root would allow every directory on the drive.
if (-not $work.Parent) { throw 'WorkRoot must not be a drive root.' }

$root = Join-Path $env:ProgramData 'ShipDeFactoryPilot'
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
& $icacls $bin /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
& $icacls $bin /setowner '*S-1-5-32-544' | Out-Null
$worker = Join-Path $bin 'agy-worker.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'agy-worker.ps1') -Destination $worker -Force
# The worker runs AGY through this Job Object host, so it needs the same protection.
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\job-host.ps1') -Destination (Join-Path $bin 'job-host.ps1') -Force

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($user in $Users) {
  if ($user -notmatch '^agy0[1-7]$') { throw "Unexpected user $user" }
  if (-not (Test-Path -LiteralPath (Join-Path $root $user) -PathType Container)) { throw "Missing $root\$user" }
  $cred = Get-Credential -UserName "$env:COMPUTERNAME\$user" -Message "Windows password for $user"
  $action = New-ScheduledTaskAction -Execute $powershell `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$worker`" -Name $user -WorkRoot `"$workPath`""
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 5) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskPath '\ShipDe\' -TaskName "ShipDe-Factory-$user" -Action $action -Settings $settings `
    -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Limited -Force | Out-Null
  $cred = $null
  Write-Output "registered \ShipDe\ShipDe-Factory-$user"
}

Write-Output ''
Write-Output 'Legacy pool, not changed by this script: C:\Tools\agy-pool and C:\Tools\agy-runs inherit'
Write-Output '"Authenticated Users: Modify", so any local user can change the worker the legacy'
Write-Output 'ShipDe-agyNN tasks run as each agy user. Retire those tasks or remove that grant.'
