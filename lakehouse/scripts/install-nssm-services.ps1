<#
.SYNOPSIS
  Registra os serviços nativos do Lakehouse (sem Docker) na lista de Serviços do Windows (services.msc),
  no mesmo padrão do App Engenharia (Startup Type = Automatic, reinício automático e rotação de logs).
.DESCRIPTION
  Serviços criados:
    1. LakehousePostgres  — PostgreSQL isolado na porta 5433 (serviço nativo via pg_ctl register)
    2. LakehouseBackend   — API Node.js + DuckDB na porta 4000 (NSSM, depende de LakehousePostgres)
    3. LakehouseIngestion — Worker Python de ingestão/simulador (NSSM, depende de LakehousePostgres)
.EXAMPLE
  # Para produção (após promover para E:\apps\Engenharia), execute em PowerShell como Administrador:
  powershell -ExecutionPolicy Bypass -File E:\apps\Engenharia\lakehouse\scripts\install-nssm-services.ps1
.EXAMPLE
  # Para testar na worktree local antes de promover:
  powershell -ExecutionPolicy Bypass -File E:\apps\Engenharia-lakehouse\lakehouse\scripts\install-nssm-services.ps1 -AppRoot E:\apps\Engenharia-lakehouse
#>
param(
  [string]$AppRoot = "",
  [string]$PostgresBin = "",
  [string]$NodeExe = "C:\Program Files\nodejs\node.exe",
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"

# Garante privilégios de Administrador para registrar serviços do Windows
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Execute este script em um PowerShell aberto como Administrador."
}

if (-not $AppRoot) {
  $AppRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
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
  throw "pg_ctl.exe não encontrado. Informe -PostgresBin."
}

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

$nssm = Join-Path $AppRoot "nssm.exe"
$lakehouse = Join-Path $AppRoot "lakehouse"
$logs = Join-Path $lakehouse "logs"
$dataDir = Join-Path $lakehouse "data"
$pgData = Join-Path $dataDir "pgdata"
$pgBin = Find-PostgresBin $PostgresBin
$pgCtl = Join-Path $pgBin "pg_ctl.exe"
$venvPy = Join-Path $lakehouse "ingestion\.venv\Scripts\python.exe"
$backendDist = Join-Path $lakehouse "backend\dist\server.js"
$cfg = Load-DotEnv (Join-Path $lakehouse ".env")
$PgPort = if ($cfg["POSTGRES_PORT"]) { $cfg["POSTGRES_PORT"] } else { "5433" }

if (-not (Test-Path $nssm)) { throw "nssm.exe não encontrado em $nssm" }
if (-not (Test-Path $NodeExe)) { throw "node.exe não encontrado em $NodeExe" }
if (-not (Test-Path $backendDist)) { throw "Backend não compilado ($backendDist). Execute primeiro setup-native-windows.ps1." }
if (-not (Test-Path (Join-Path $pgData "PG_VERSION"))) {
  throw "Cluster PostgreSQL não inicializado em $pgData. Execute primeiro setup-native-windows.ps1."
}

New-Item -ItemType Directory -Path $logs -Force | Out-Null

# Garante permissão NTFS para Local System e Network Service nas pastas de dados e logs
Write-Host "Aplicando permissões NTFS para Local System em $dataDir e $logs..."
& icacls $dataDir /grant "NT AUTHORITY\SYSTEM:(OI)(CI)F" /grant "NT AUTHORITY\NETWORK SERVICE:(OI)(CI)F" /T /Q | Out-Null
& icacls $logs /grant "NT AUTHORITY\SYSTEM:(OI)(CI)F" /T /Q | Out-Null

function Register-NssmService {
  param(
    [string]$Name,
    [string]$DisplayName,
    [string]$Description,
    [string]$Binary,
    [string]$WorkDir,
    [string]$Arguments,
    [string]$DependsOn = ""
  )
  if (-not (Get-Service -Name $Name -ErrorAction SilentlyContinue)) {
    & $nssm install $Name $Binary
  } else {
    & $nssm set $Name Application $Binary
  }
  & $nssm set $Name AppDirectory $WorkDir
  & $nssm set $Name AppParameters $Arguments
  & $nssm set $Name DisplayName $DisplayName
  & $nssm set $Name Description $Description
  & $nssm set $Name Start SERVICE_AUTO_START
  & $nssm set $Name AppExit Default Restart
  & $nssm set $Name AppRestartDelay 5000
  & $nssm set $Name AppStdout (Join-Path $logs "$Name-stdout.log")
  & $nssm set $Name AppStderr (Join-Path $logs "$Name-stderr.log")
  & $nssm set $Name AppRotateFiles 1
  & $nssm set $Name AppRotateOnline 1
  & $nssm set $Name AppRotateBytes 10485760
  if ($DependsOn) {
    & $nssm set $Name DependOnService $DependsOn
  }
}

# 1. PostgreSQL como serviço nativo do Windows (pg_ctl reduz privilégios admin automaticamente ao iniciar como Local System)
if (-not (Get-Service -Name "LakehousePostgres" -ErrorAction SilentlyContinue)) {
  Write-Host "Registrando serviço LakehousePostgres (porta $PgPort)..."
  & $pgCtl register -N "LakehousePostgres" -D $pgData -S auto -o "-p $PgPort"
  & sc.exe config LakehousePostgres DisplayName= "App Engenharia - Lakehouse PostgreSQL" | Out-Null
  & sc.exe description LakehousePostgres "Banco PostgreSQL isolado do Lakehouse Industrial (porta $PgPort)." | Out-Null
  & sc.exe failure LakehousePostgres reset= 86400 actions= restart/5000/restart/5000/restart/10000 | Out-Null
} else {
  Write-Host "Serviço LakehousePostgres já existe."
}

# 2. Backend Node.js + DuckDB via NSSM
Write-Host "Registrando serviço LakehouseBackend..."
Register-NssmService -Name "LakehouseBackend" `
  -DisplayName "App Engenharia - Lakehouse Backend" `
  -Description "API REST/SSE e motor analítico DuckDB do Lakehouse Industrial (porta 4000)." `
  -Binary $NodeExe -WorkDir (Join-Path $lakehouse "backend") -Arguments "dist\server.js" `
  -DependsOn "LakehousePostgres"

# 3. Worker Python de Ingestão via NSSM
if (Test-Path $venvPy) {
  Write-Host "Registrando serviço LakehouseIngestion..."
  Register-NssmService -Name "LakehouseIngestion" `
    -DisplayName "App Engenharia - Lakehouse Ingestion" `
    -Description "Worker Python de coleta PI/Simulador e gravação Parquet Bronze do Lakehouse." `
    -Binary $venvPy -WorkDir (Join-Path $lakehouse "ingestion\src") -Arguments "generator.py" `
    -DependsOn "LakehousePostgres"
}

if (-not $NoStart) {
  Write-Host "Iniciando serviços..."
  Start-Service -Name "LakehousePostgres"
  Start-Sleep -Seconds 3
  Start-Service -Name "LakehouseBackend"
  if (Get-Service -Name "LakehouseIngestion" -ErrorAction SilentlyContinue) {
    Start-Service -Name "LakehouseIngestion"
  }
}

Get-Service -Name "Lakehouse*" | Select-Object Status, Name, DisplayName, StartType | Format-Table -AutoSize
