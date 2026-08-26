<#
  Restores a mysqldump, and verifies it by counting rows in the key tables.

  A backup nobody has restored is not a backup. Restore into a THROWAWAY
  database first — the default target is deliberately not `inventory`.

  Usage:
    $env:MYSQL_PWD = "..."
    powershell -File scripts\restore.ps1 -File backups\inventory-20260819-120000.sql
#>
param(
  [Parameter(Mandatory = $true)][string]$File,
  [string]$Database = "inventory_restore_test",
  [string]$User = "root"
)

$ErrorActionPreference = "Stop"
$bin = "C:\Program Files\MySQL\MySQL Server 8.4\bin"

if (-not (Test-Path $File)) { Write-Error "No such dump: $File"; exit 1 }
if (-not $env:MYSQL_PWD) { Write-Error 'Set $env:MYSQL_PWD first'; exit 1 }

if ($Database -eq "inventory") {
  Write-Warning "Restoring over the live development database."
  $confirm = Read-Host "Type the database name to confirm"
  if ($confirm -ne "inventory") { Write-Host "Aborted."; exit 1 }
}

Write-Host "Restoring $File into $Database..."

# The dump carries CREATE DATABASE for its original name, so replay it into a
# fresh schema by stripping those statements and selecting the target instead.
& "$bin\mysql.exe" -u $User -e "DROP DATABASE IF EXISTS ``$Database``; CREATE DATABASE ``$Database`` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"

(Get-Content $File) |
  Where-Object { $_ -notmatch '^(CREATE DATABASE|USE `)' } |
  & "$bin\mysql.exe" -u $User $Database

if ($LASTEXITCODE -ne 0) { Write-Error "Restore failed"; exit 1 }

Write-Host "`nVerifying the restore:"
& "$bin\mysql.exe" -u $User $Database -e @"
SELECT 'products' AS table_name, COUNT(*) AS rows FROM products
UNION ALL SELECT 'product_variants', COUNT(*) FROM product_variants
UNION ALL SELECT 'stock_items', COUNT(*) FROM stock_items
UNION ALL SELECT 'stock_ledger', COUNT(*) FROM stock_ledger
UNION ALL SELECT 'orders', COUNT(*) FROM orders
UNION ALL SELECT 'order_lines', COUNT(*) FROM order_lines;
"@

Write-Host "`nLedger-versus-stock check (must return no rows):"
& "$bin\mysql.exe" -u $User $Database -e @"
SELECT si.variant_id, si.warehouse_id, si.on_hand, COALESCE(SUM(sl.qty_delta), 0) AS ledger_qty
  FROM stock_items si
  LEFT JOIN stock_ledger sl
    ON sl.variant_id = si.variant_id AND sl.warehouse_id = si.warehouse_id
 GROUP BY si.variant_id, si.warehouse_id, si.on_hand
HAVING si.on_hand <> COALESCE(SUM(sl.qty_delta), 0);
"@

Write-Host "`nRestore verified into $Database."
