<#
.SYNOPSIS
  Inicia os processos nativos do Lakehouse (PostgreSQL 5433 + Backend API 4000 + Worker Python) sem Docker.
#>
param(
  [string]$PostgresBin = "",
  [switch]$NoIngestion
)

$ErrorActionPreference = "Stop"

$LakehouseRoot = Split-Path -Parent $PSScriptRoot
$DataRoot = Join-Path $LakehouseRoot "data"
$PgDataDir = Join-Path $DataRoot "pgdata"
$LogsDir = Join-Path $LakehouseRoot "logs"
$EnvFile = Join-Path $LakehouseRoot ".env"

New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null

function Load-DotEnv([string]$Path) {
  $map = @{}
  if (-not (Test-Path $Path)) { return $map }
  foreach ($line in Get-Content $Path) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#") -or -not $trimmed.Contains("=")) { continue }
    $parts = $trimmed.Split("=", 2)
    $map[$parts[0].Trim()] = $parts[1].Trim().Trim('"').Trim("'")
  }
  return $map
}

function Find-PostgresBin([string]$Preferred) {
  $candidates = @($Preferred, $env:POSTGRES_BIN,
    "C:\Program Files\PostgreSQL\17\bin", "C:\Program Files\PostgreSQL\16\bin",
    "C:\Program Files\PostgreSQL\15\bin", "C:\Program Files\PostgreSQL\14\bin",
    "C:\Program Files\PostgreSQL\13\bin", "C:\Program Files\PostgreSQL\12\bin",
    "E:\Eamon\db\PostgreSQL\12\rdbms\bin")
  foreach ($dir in $candidates) {
    if ($dir -and (Test-Path (Join-Path $dir "pg_ctl.exe"))) { return $dir }
  }
  throw "PostgreSQL não encontrado. Execute primeiro setup-native-windows.ps1."
}

$cfg = Load-DotEnv $EnvFile
if ($cfg["LAKEHOUSE_DATABASE_ENGINE"] -eq "sqlserver") {
  $managed = Get-Service -Name "Lakehouse" -ErrorAction SilentlyContinue
  if (-not $managed) {
    throw "Registre o serviço Lakehouse com install-nssm-services.ps1 antes de iniciar no modo SQL Server."
  }
  Start-Service -InputObject $managed
  return
}
$PgPort = if ($cfg["POSTGRES_PORT"]) { $cfg["POSTGRES_PORT"] } else { "5433" }
$PgUser = if ($cfg["POSTGRES_USER"]) { $cfg["POSTGRES_USER"] } else { "lakehouse_admin" }
$ApiPort = if ($cfg["PORT"]) { $cfg["PORT"] } else { "4000" }

if (-not (Test-Path (Join-Path $PgDataDir "PG_VERSION"))) {
  throw "Cluster PostgreSQL não inicializado em $PgDataDir. Execute primeiro: npm run lakehouse:setup"
}

$pgBin = Find-PostgresBin $PostgresBin
$pgCtl = Join-Path $pgBin "pg_ctl.exe"
$pgReady = Join-Path $pgBin "pg_isready.exe"

# 1. PostgreSQL (pg_ctl sem -Wait/pipe reduz token admin no Windows sem travar handles)
& $pgReady -h 127.0.0.1 -p $PgPort -U $PgUser | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Iniciando PostgreSQL do Lakehouse (porta $PgPort)..."
  $pgLog = Join-Path $LogsDir "postgres.log"
  Start-Process -FilePath $pgCtl -ArgumentList @("-D", "`"$PgDataDir`"", "-l", "`"$pgLog`"", "-o", "`"-p $PgPort`"", "start") `
    -WindowStyle Hidden | Out-Null
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    & $pgReady -h 127.0.0.1 -p $PgPort -U $PgUser | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw "PostgreSQL não respondeu na porta $PgPort. Verifique $pgLog." }
} else {
  Write-Host "PostgreSQL do Lakehouse já está em execução na porta $PgPort."
}

# 2. Backend Node.js
$backendDist = Join-Path $LakehouseRoot "backend\dist\server.js"
if (-not (Test-Path $backendDist)) {
  throw "Backend não compilado ($backendDist ausente). Execute: npm run lakehouse:setup"
}

$backendPidFile = Join-Path $LogsDir "backend.pid"
$backendRunning = $false
if (Test-Path $backendPidFile) {
  $oldPid = (Get-Content $backendPidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($oldPid -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
    $backendRunning = $true
    Write-Host "Backend Lakehouse já está em execução (PID $oldPid)."
  }
}

if (-not $backendRunning) {
  Write-Host "Iniciando Backend Lakehouse na porta $ApiPort..."
  $nodeExe = (Get-Command node.exe).Source
  $proc = Start-Process -FilePath $nodeExe -ArgumentList $backendDist `
    -WorkingDirectory (Join-Path $LakehouseRoot "backend") `
    -RedirectStandardOutput (Join-Path $LogsDir "backend-stdout.log") `
    -RedirectStandardError (Join-Path $LogsDir "backend-stderr.log") `
    -WindowStyle Hidden -PassThru
  Set-Content -Path $backendPidFile -Value $proc.Id
}

# Aguarda /health responder
$healthy = $false
for ($i = 0; $i -lt 40; $i++) {
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$ApiPort/health" -TimeoutSec 2
    if ($health.status -eq "ok") {
      $healthy = $true
      break
    }
  } catch {
    Start-Sleep -Milliseconds 500
  }
}
if (-not $healthy) {
  Write-Warning "Backend Lakehouse ainda não respondeu em http://127.0.0.1:$ApiPort/health. Verifique logs em $LogsDir."
} else {
  Write-Host "Backend Lakehouse saudável em http://127.0.0.1:$ApiPort/health"
}

# 3. Worker Python de ingestão
if (-not $NoIngestion) {
  $ingestionService = Get-Service -Name "Lakehouse", "LakehouseIngestion" -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($ingestionService) {
    Write-Host "Worker de ingestao gerenciado pelo servico $($ingestionService.Name) (estado: $($ingestionService.Status))."
    return
  }

  $venvPy = Join-Path $LakehouseRoot "ingestion\.venv\Scripts\python.exe"
  $genScript = Join-Path $LakehouseRoot "ingestion\src\generator.py"
  $ingPidFile = Join-Path $LogsDir "ingestion.pid"
  $ingRunning = $false
  if (Test-Path $ingPidFile) {
    $oldPid = (Get-Content $ingPidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($oldPid -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
      $ingRunning = $true
      Write-Host "Worker de Ingestão já está em execução (PID $oldPid)."
    }
  }
  if (-not $ingRunning) {
    if (Test-Path $venvPy) {
      Write-Host "Iniciando Worker Python de Ingestão..."
      $proc = Start-Process -FilePath $venvPy -ArgumentList $genScript `
        -WorkingDirectory (Join-Path $LakehouseRoot "ingestion\src") `
        -RedirectStandardOutput (Join-Path $LogsDir "ingestion-stdout.log") `
        -RedirectStandardError (Join-Path $LogsDir "ingestion-stderr.log") `
        -WindowStyle Hidden -PassThru
      Set-Content -Path $ingPidFile -Value $proc.Id
      Write-Host "Worker de Ingestão iniciado (PID $($proc.Id))."
    } else {
      Write-Warning "Ambiente Python não encontrado em $venvPy. Execute setup-native-windows.ps1 para habilitar ingestão."
    }
  }
}
