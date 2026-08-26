# Stops the local MySQL 8.4 instance cleanly.
$mysqladmin = "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysqladmin.exe"

if (-not (Get-Process mysqld -ErrorAction SilentlyContinue)) {
    Write-Host "MySQL is not running."
    exit 0
}

& $mysqladmin -u root -p shutdown
Start-Sleep -Seconds 3
if (Get-Process mysqld -ErrorAction SilentlyContinue) {
    Write-Warning "MySQL is still running; shut it down manually if that is unexpected."
} else {
    Write-Host "MySQL stopped."
}
