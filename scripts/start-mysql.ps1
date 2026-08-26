# Starts the local MySQL 8.4 instance used by this project.
#
# MySQL was installed via winget without administrator rights, so it is NOT a
# Windows service — it runs as a normal background process owned by your user
# and does not survive a reboot. Run this after each restart, before `pnpm dev`.
#
#   powershell -ExecutionPolicy Bypass -File scripts\start-mysql.ps1
#
# To convert it into an auto-starting Windows service instead, see
# scripts\install-mysql-service.ps1 (needs an elevated prompt).

$mysqld = "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysqld.exe"
$config = "C:\Users\HP\mysql84\my.ini"

if (Get-Process mysqld -ErrorAction SilentlyContinue) {
    Write-Host "MySQL is already running."
    exit 0
}

if (-not (Test-Path $mysqld)) {
    Write-Error "mysqld not found at $mysqld. Reinstall with: winget install Oracle.MySQL"
    exit 1
}

Start-Process -FilePath $mysqld -ArgumentList "--defaults-file=$config" -WindowStyle Hidden
Start-Sleep -Seconds 5

if (Get-Process mysqld -ErrorAction SilentlyContinue) {
    Write-Host "MySQL started. Data: C:\Users\HP\mysql84\data  Log: C:\Users\HP\mysql84\error.log"
} else {
    Write-Error "MySQL failed to start. Last lines of the error log:"
    Get-Content "C:\Users\HP\mysql84\error.log" -Tail 20
    exit 1
}
