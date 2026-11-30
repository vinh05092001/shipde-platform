<#
  One-time setup of the factory AGY pool. The operator runs it in an elevated
  PowerShell; no agent runs it. For each agy01..agy07 it asks for that user's
  Windows password (used only to register the task, never written anywhere).

  - Copies agy-worker.ps1 to %ProgramData%\ShipDeFactoryPilot\bin, a folder
    only SYSTEM and Administrators can change (Users may read and run).
  - Registers \ShipDe\ShipDe-Factory-agyNN to run that copy as agyNN.
  - Leaves the legacy \ShipDe\ShipDe-agyNN tasks, C:\Tools\agy-pool and
    C:\Tools\agy-runs untouched, and prints what to fix there.
#>
param([string[]]$Users = @('agy01', 'agy02', 'agy03', 'agy04', 'agy05', 'agy06', 'agy07'))
$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this in an elevated PowerShell.' }

$root = Join-Path $env:ProgramData 'ShipDeFactoryPilot'
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
& $icacls $bin /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
& $icacls $bin /setowner '*S-1-5-32-544' | Out-Null
$worker = Join-Path $bin 'agy-worker.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'agy-worker.ps1') -Destination $worker -Force

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($user in $Users) {
  if ($user -notmatch '^agy0[1-7]$') { throw "Unexpected user $user" }
  if (-not (Test-Path -LiteralPath (Join-Path $root $user) -PathType Container)) { throw "Missing $root\$user" }
  $cred = Get-Credential -UserName "$env:COMPUTERNAME\$user" -Message "Windows password for $user"
  $action = New-ScheduledTaskAction -Execute $powershell `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$worker`" -Name $user"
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
