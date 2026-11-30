<#
  One-time setup of the factory AGY pool. The operator runs it in an elevated
  PowerShell; no agent runs it. For each worker in -Users (never agy08, the
  coordinator) it asks for that user's Windows password (used only to register
  the task, never written anywhere).

  - Copies agy-worker.ps1 and job-host.ps1 to ShipDeFactoryAgy in Program Files, a
    folder only SYSTEM and Administrators can change (Users may read and run). It is
    not under ShipDeFactoryPilot: the operator's full control there would let a
    process without elevation replace it. The owner and ACL of the folder and both
    files are read back first; any difference or error stops the script before a
    task is registered. An existing folder that differs is refused, not repaired.
  - Registers \ShipDe\ShipDe-Factory-agyNN to run that copy as agyNN. The task
    only runs jobs inside -WorkRoot, an existing plain directory the operator
    names. This script does not change that directory's permissions.
  - Leaves the legacy \ShipDe\ShipDe-agyNN tasks, C:\Tools\agy-pool and
    C:\Tools\agy-runs untouched, and prints what to fix there.
#>
param(
  [Parameter(Mandatory)][string]$WorkRoot,
  [string[]]$Users = @('agy01', 'agy02', 'agy03', 'agy04', 'agy05', 'agy06', 'agy07', 'agy09', 'agy10')
)
$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this in an elevated PowerShell.' }

# A real directory or file, reached through no link.
function Assert-Plain([string]$path, [bool]$directory) {
  $item = Get-Item -LiteralPath $path -Force
  if ($item.PSIsContainer -ne $directory) { throw "Unexpected kind of item: $path" }
  for ($d = $item; $d; $d = $(if ($d -is [IO.FileInfo]) { $d.Directory } else { $d.Parent })) {
    if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Must not pass through a link: $path" }
  }
}

# Owner Administrators. SYSTEM and Administrators: full control. Users: read and run. Nothing else.
function New-AdminOnlyAcl([bool]$directory) {
  $kind = if ($directory) { 'DirectorySecurity' } else { 'FileSecurity' }
  $acl = New-Object "Security.AccessControl.$kind"
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner([Security.Principal.SecurityIdentifier]'S-1-5-32-544')
  $inherit = if ($directory) { 'ContainerInherit, ObjectInherit' } else { 'None' }
  foreach ($e in @(@('S-1-5-18', 'FullControl'), @('S-1-5-32-544', 'FullControl'), @('S-1-5-32-545', 'ReadAndExecute'))) {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
          [Security.Principal.SecurityIdentifier]$e[0], $e[1], $inherit, 'None', 'Allow')))
  }
  return $acl
}

function Get-AclText($acl) {
  $sid = [Security.Principal.SecurityIdentifier]
  $rules = foreach ($r in $acl.GetAccessRules($true, $true, $sid)) {
    "$($r.IdentityReference.Value) $($r.AccessControlType) $([int]$r.FileSystemRights) " +
    "$($r.InheritanceFlags) $($r.PropagationFlags) $($r.IsInherited)"
  }
  "$($acl.GetOwner($sid).Value) $($acl.AreAccessRulesProtected) " + (@($rules | Sort-Object) -join '; ')
}

function Assert-AdminOnly([string]$path, [bool]$directory) {
  Assert-Plain $path $directory
  if ((Get-AclText (Get-Acl -LiteralPath $path)) -ne (Get-AclText (New-AdminOnlyAcl $directory))) {
    throw "Unexpected owner or permissions: $path"
  }
}

function Install-Protected([string]$bin, [string[]]$sources) {
  # A new folder gets its ACL as it is created. An existing one must already match.
  if (-not (Test-Path -LiteralPath $bin)) {
    [IO.Directory]::CreateDirectory($bin, (New-AdminOnlyAcl $true)) | Out-Null
  }
  Assert-AdminOnly $bin $true
  $files = foreach ($source in $sources) {
    $file = Join-Path $bin (Split-Path -Leaf $source)
    # A fresh file, so no old permissions or links carry over.
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    Copy-Item -LiteralPath $source -Destination $file
    [IO.File]::SetAccessControl($file, (New-AdminOnlyAcl $false))
    $file
  }
  foreach ($file in $files) { Assert-AdminOnly $file $false }
}

if (-not [IO.Path]::IsPathRooted($WorkRoot)) { throw 'WorkRoot must be an absolute path.' }
$work = Get-Item -LiteralPath $WorkRoot -Force
Assert-Plain $WorkRoot $true
$workPath = $work.FullName.TrimEnd('\')
# A drive root would allow every directory on the drive.
if (-not $work.Parent) { throw 'WorkRoot must not be a drive root.' }

$root = Join-Path $env:ProgramData 'ShipDeFactoryPilot'
$bin = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ShipDeFactoryAgy'
$worker = Join-Path $bin 'agy-worker.ps1'
# The worker runs AGY through the Job Object host, so both need the same protection.
Install-Protected $bin @((Join-Path $PSScriptRoot 'agy-worker.ps1'), (Join-Path $PSScriptRoot '..\job-host.ps1'))

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($user in $Users) {
  if ($user -notmatch '^agy(?:0[1-79]|10)$') { throw "Unexpected user $user" }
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
