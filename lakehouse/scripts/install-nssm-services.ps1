<#
.SYNOPSIS
  Registra os serviços nativos do Lakehouse (sem Docker) na lista de Serviços do Windows (services.msc),
  no mesmo padrão do App Engenharia (Startup Type = Automatic, reinício automático e rotação de logs).
.DESCRIPTION
  Serviços criados:
    Lakehouse — API Node.js, DuckDB e coletor Python via NSSM.
    No modo legado, registra também LakehousePostgres.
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
$venvPy = Join-Path $lakehouse "ingestion\.venv\Scripts\python.exe"
$backendDist = Join-Path $lakehouse "backend\dist\server.js"
$supervisor = Join-Path $lakehouse "scripts\run-service.cjs"
$cfg = Load-DotEnv (Join-Path $lakehouse ".env")
$sqlServer = $cfg["LAKEHOUSE_DATABASE_ENGINE"] -eq "sqlserver"
$PgPort = if ($cfg["POSTGRES_PORT"]) { $cfg["POSTGRES_PORT"] } else { "5433" }

if (-not (Test-Path $nssm)) { throw "nssm.exe não encontrado em $nssm" }
if (-not (Test-Path $NodeExe)) { throw "node.exe não encontrado em $NodeExe" }
if (-not (Test-Path $backendDist)) { throw "Backend não compilado ($backendDist). Execute primeiro setup-native-windows.ps1." }
if (-not (Test-Path $venvPy)) { throw "Python do coletor não encontrado em $venvPy." }
if (-not (Test-Path $supervisor)) { throw "Supervisor não encontrado em $supervisor." }
if (-not $sqlServer -and -not (Test-Path (Join-Path $pgData "PG_VERSION"))) {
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
  & $nssm set $Name AppStopMethodConsole 20000
  & $nssm set $Name AppStdout (Join-Path $logs "$Name-stdout.log")
  & $nssm set $Name AppStderr (Join-Path $logs "$Name-stderr.log")
  & $nssm set $Name AppRotateFiles 1
  & $nssm set $Name AppRotateOnline 1
  & $nssm set $Name AppRotateBytes 10485760
  if ($DependsOn) {
    & $nssm set $Name DependOnService $DependsOn
  } else {
    & sc.exe config $Name "depend=" "/" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Falha ao limpar dependências de $Name." }
  }
}

# 1. PostgreSQL como serviço nativo do Windows (pg_ctl reduz privilégios admin automaticamente ao iniciar como Local System)
if (-not $sqlServer -and -not (Get-Service -Name "LakehousePostgres" -ErrorAction SilentlyContinue)) {
  $pgCtl = Join-Path (Find-PostgresBin $PostgresBin) "pg_ctl.exe"
  Write-Host "Registrando serviço LakehousePostgres (porta $PgPort)..."
  & $pgCtl register -N "LakehousePostgres" -D $pgData -S auto -o "-p $PgPort"
  & sc.exe config LakehousePostgres DisplayName= "App Engenharia - Lakehouse PostgreSQL" | Out-Null
  & sc.exe description LakehousePostgres "Banco PostgreSQL isolado do Lakehouse Industrial (porta $PgPort)." | Out-Null
  & sc.exe failure LakehousePostgres reset= 86400 actions= restart/5000/restart/5000/restart/10000 | Out-Null
} elseif (-not $sqlServer) {
  Write-Host "Serviço LakehousePostgres já existe."
}

foreach ($previous in "LakehouseBackend", "LakehouseIngestion") {
  $registered = Get-Service -Name $previous -ErrorAction SilentlyContinue
  if ($registered -and -not $NoStart) {
    Stop-Service -InputObject $registered
    Set-Service -Name $previous -StartupType Disabled
  }
}

Write-Host "Registrando serviço Lakehouse..."
$dependency = if ($sqlServer) { "" } else { "LakehousePostgres" }
Register-NssmService -Name "Lakehouse" `
  -DisplayName "Lakehouse" `
  -Description "API REST/SSE, consultas DuckDB e coleta PI com gravação Parquet." `
  -Binary $NodeExe -WorkDir $lakehouse -Arguments "scripts\run-service.cjs" `
  -DependsOn $dependency

if (-not $NoStart) {
  Write-Host "Iniciando serviços..."
  if (-not $sqlServer) {
    Start-Service -Name "LakehousePostgres"
    Start-Sleep -Seconds 3
  }
  Restart-Service -Name "Lakehouse"
}

Get-Service -Name "Lakehouse*" | Select-Object Status, Name, DisplayName, StartType | Format-Table -AutoSize
