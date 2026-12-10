<#
.SYNOPSIS
  Encerra os processos nativos locais do Lakehouse (Ingestion Worker, Backend API e PostgreSQL 5433).
#>
param(
  [string]$PostgresBin = ""
)

$ErrorActionPreference = "Continue"

$LakehouseRoot = Split-Path -Parent $PSScriptRoot
$PgDataDir = Join-Path $LakehouseRoot "data\pgdata"
$LogsDir = Join-Path $LakehouseRoot "logs"
$envPath = Join-Path $LakehouseRoot ".env"
if ((Test-Path -LiteralPath $envPath) -and
    (Select-String -LiteralPath $envPath -Pattern '^\s*LAKEHOUSE_DATABASE_ENGINE\s*=\s*["'']?sqlserver["'']?\s*$' -Quiet)) {
  $managed = Get-Service -Name "Lakehouse" -ErrorAction SilentlyContinue
  if ($managed) { Stop-Service -InputObject $managed }
  return
}

foreach ($name in @("ingestion", "backend")) {
  $pidFile = Join-Path $LogsDir "$name.pid"
  if (Test-Path $pidFile) {
    $procId = (Get-Content $pidFile | Select-Object -First 1)
    if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
      Write-Host "Encerrando $name (PID $procId)..."
      Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  }
}

$candidates = @($PostgresBin, $env:POSTGRES_BIN,
  "C:\Program Files\PostgreSQL\17\bin", "C:\Program Files\PostgreSQL\16\bin",
  "C:\Program Files\PostgreSQL\15\bin", "C:\Program Files\PostgreSQL\14\bin",
  "C:\Program Files\PostgreSQL\13\bin", "C:\Program Files\PostgreSQL\12\bin",
  "E:\Eamon\db\PostgreSQL\12\rdbms\bin")
$pgCtl = $null
foreach ($dir in $candidates) {
  if ($dir -and (Test-Path (Join-Path $dir "pg_ctl.exe"))) {
    $pgCtl = Join-Path $dir "pg_ctl.exe"
    break
  }
}

if ($pgCtl -and (Test-Path (Join-Path $PgDataDir "postmaster.pid"))) {
  Write-Host "Encerrando PostgreSQL do Lakehouse..."
  Start-Process -FilePath $pgCtl -ArgumentList @("-D", "`"$PgDataDir`"", "stop", "-m", "fast") `
    -WindowStyle Hidden -Wait | Out-Null
}

Write-Host "Serviços locais do Lakehouse encerrados."
