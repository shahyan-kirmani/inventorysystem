# OPTIONAL: registers MySQL 8.4 as an auto-starting Windows service.
# Must be run from an ELEVATED PowerShell prompt (Run as administrator).
#
# After this, scripts\start-mysql.ps1 is no longer needed — use:
#   net start MySQL84 / net stop MySQL84

#Requires -RunAsAdministrator

$mysqld = "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysqld.exe"
$config = "C:\Users\HP\mysql84\my.ini"

if (Get-Process mysqld -ErrorAction SilentlyContinue) {
    Write-Host "Stopping the standalone mysqld first..."
    Stop-Process -Name mysqld -Force
    Start-Sleep -Seconds 3
}

& $mysqld --install MySQL84 --defaults-file=$config
Set-Service -Name MySQL84 -StartupType Automatic
Start-Service -Name MySQL84
Get-Service MySQL84 | Format-Table Name, Status, StartType
