<#
  Takes a mysqldump of the inventory database.

  Usage:
    powershell -File scripts\backup.ps1                    # to .\backups
    powershell -File scripts\backup.ps1 -OutDir D:\backups

  Single-transaction keeps the dump consistent without locking writers out, and
  routines/triggers/events are included so a restore reproduces the whole schema.
#>
param(
  [string]$Database = "inventory",
  [string]$User = "root",
  [string]$OutDir = "backups"
)

$ErrorActionPreference = "Stop"
$bin = "C:\Program Files\MySQL\MySQL Server 8.4\bin"

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$file = Join-Path $OutDir "$Database-$stamp.sql"

if (-not $env:MYSQL_PWD) {
  Write-Host "Set MYSQL_PWD first so the password is not in your shell history:"
  Write-Host '  $env:MYSQL_PWD = "..."'
  exit 1
}

& "$bin\mysqldump.exe" `
  --user=$User `
  --single-transaction `
  --routines --triggers --events `
  --hex-blob `
  --databases $Database | Out-File -FilePath $file -Encoding utf8

if ($LASTEXITCODE -ne 0) { Write-Error "mysqldump failed"; exit 1 }

$size = [math]::Round((Get-Item $file).Length / 1MB, 2)
Write-Host "Wrote $file ($size MB)"
Write-Host "Verify it restores before you rely on it: scripts\restore.ps1 -File $file -Database inventory_restore_test"
