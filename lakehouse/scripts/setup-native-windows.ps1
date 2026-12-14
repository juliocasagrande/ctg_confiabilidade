<#
.SYNOPSIS
  Prepara o serviço Lakehouse para rodar nativamente no Windows (SEM Docker, SEM MinIO e SEM Dagster).
.DESCRIPTION
  1. Localiza binários do PostgreSQL e inicializa um cluster isolado em lakehouse\data\pgdata (porta 5433).
  2. Cria o usuário/banco industrial_catalog e aplica init.sql, seed.sql e 03-pi-catalog-seed.sql.
  3. Cria as pastas locais das camadas Medallion (bronze/silver/gold/raw-binaries/ml-artifacts) e spool.
  4. Instala dependências e compila lakehouse\backend (TypeScript -> dist\server.js).
  5. Cria ambiente virtual Python (.venv) e instala dependências de lakehouse\ingestion.
#>
param(
  [string]$PostgresBin = "",
  [string]$PythonExe = "",
  [switch]$SkipBackendBuild,
  [switch]$SkipPythonVenv
)

$ErrorActionPreference = "Stop"

$LakehouseRoot = Split-Path -Parent $PSScriptRoot
$DataRoot = Join-Path $LakehouseRoot "data"
$PgDataDir = Join-Path $DataRoot "pgdata"
$StorageDir = Join-Path $DataRoot "storage"
$SpoolDir = Join-Path $DataRoot "spool"
$LogsDir = Join-Path $LakehouseRoot "logs"
$EnvFile = Join-Path $LakehouseRoot ".env"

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
  $candidates = @()
  if ($Preferred) { $candidates += $Preferred }
  if ($env:POSTGRES_BIN) { $candidates += $env:POSTGRES_BIN }
  $candidates += @(
    "C:\Program Files\PostgreSQL\17\bin",
    "C:\Program Files\PostgreSQL\16\bin",
    "C:\Program Files\PostgreSQL\15\bin",
    "C:\Program Files\PostgreSQL\14\bin",
    "C:\Program Files\PostgreSQL\13\bin",
    "C:\Program Files\PostgreSQL\12\bin",
    "E:\Eamon\db\PostgreSQL\12\rdbms\bin"
  )
  foreach ($dir in $candidates) {
    if ($dir -and (Test-Path (Join-Path $dir "initdb.exe")) -and (Test-Path (Join-Path $dir "pg_ctl.exe"))) {
      return $dir
    }
  }
  $cmd = Get-Command initdb.exe -ErrorAction SilentlyContinue
  if ($cmd) { return Split-Path -Parent $cmd.Source }
  throw "Binários do PostgreSQL (initdb.exe / pg_ctl.exe) não encontrados. Informe -PostgresBin ou defina POSTGRES_BIN."
}

function Find-Python([string]$Preferred) {
  if ($Preferred -and (Test-Path $Preferred)) { return $Preferred }
  if ($env:LAKEHOUSE_PYTHON -and (Test-Path $env:LAKEHOUSE_PYTHON)) { return $env:LAKEHOUSE_PYTHON }
  $cmd = Get-Command python.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw "Python não encontrado no PATH. Informe -PythonExe ou defina LAKEHOUSE_PYTHON."
}

$cfg = Load-DotEnv $EnvFile
$sqlServer = $cfg["LAKEHOUSE_DATABASE_ENGINE"] -eq "sqlserver"
$PgPort = if ($cfg["POSTGRES_PORT"]) { $cfg["POSTGRES_PORT"] } else { "5433" }
$PgUser = if ($cfg["POSTGRES_USER"]) { $cfg["POSTGRES_USER"] } else { "lakehouse_admin" }
$PgPass = $cfg["POSTGRES_PASSWORD"]
if (-not $sqlServer -and -not $PgPass) { throw "Configure POSTGRES_PASSWORD e DATABASE_URL no arquivo lakehouse/.env antes de iniciar." }
$PgDb   = if ($cfg["POSTGRES_DB"]) { $cfg["POSTGRES_DB"] } else { "industrial_catalog" }

Write-Host "=== [1/5] Criando diretórios locais (storage, spool, logs) ==="
foreach ($sub in @("bronze", "silver", "gold", "raw-binaries", "ml-artifacts")) {
  New-Item -ItemType Directory -Path (Join-Path $StorageDir $sub) -Force | Out-Null
}
New-Item -ItemType Directory -Path $SpoolDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null

if (-not $sqlServer) {
  Write-Host "=== [2/5] Configurando cluster PostgreSQL isolado na porta $PgPort ==="
  $pgBin = Find-PostgresBin $PostgresBin
  Write-Host "PostgreSQL bin: $pgBin"
  $initdb = Join-Path $pgBin "initdb.exe"
  $pgExe  = Join-Path $pgBin "postgres.exe"
  $pgCtl  = Join-Path $pgBin "pg_ctl.exe"
  $psql   = Join-Path $pgBin "psql.exe"
  $pgReady = Join-Path $pgBin "pg_isready.exe"

  $firstInit = -not (Test-Path (Join-Path $PgDataDir "PG_VERSION"))
  if ($firstInit) {
    New-Item -ItemType Directory -Path $PgDataDir -Force | Out-Null
    $pwFile = Join-Path $DataRoot ".pgpass.tmp"
    [System.IO.File]::WriteAllText($pwFile, $PgPass, [System.Text.UTF8Encoding]::new($false))
    try {
      & $initdb -D $PgDataDir -U $PgUser --pwfile=$pwFile -E UTF8 --auth=scram-sha-256 --locale=C | Out-Host
      if ($LASTEXITCODE -ne 0) {
        # Fallback para md5 caso PostgreSQL mais antigo rejeite scram-sha-256 no initdb
        Remove-Item -Recurse -Force $PgDataDir
        New-Item -ItemType Directory -Path $PgDataDir -Force | Out-Null
        & $initdb -D $PgDataDir -U $PgUser --pwfile=$pwFile -E UTF8 --auth=md5 --locale=C | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Falha ao executar initdb." }
      }
    } finally {
      Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
    }

    $pgConf = Join-Path $PgDataDir "postgresql.conf"
    Add-Content -Path $pgConf -Value @"

# Lakehouse native Windows overrides
listen_addresses = '127.0.0.1'
port = $PgPort
max_connections = 100
shared_buffers = 128MB
work_mem = 8MB
"@
  }

  # Inicia PostgreSQL temporariamente se ainda não estiver rodando
  # Usa pg_ctl sem -Wait nem pipe/redirecionamento: o pg_ctl reduz privilégio admin no Windows e grava em -l.
  $pgLog = Join-Path $LogsDir "postgres.log"
  & $pgReady -h 127.0.0.1 -p $PgPort -U $PgUser | Out-Null
  $startedHere = $false
  if ($LASTEXITCODE -ne 0) {
    Start-Process -FilePath $pgCtl -ArgumentList @("-D", "`"$PgDataDir`"", "-l", "`"$pgLog`"", "-o", "`"-p $PgPort`"", "start") `
      -WindowStyle Hidden | Out-Null
    $startedHere = $true
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
      & $pgReady -h 127.0.0.1 -p $PgPort -U $PgUser | Out-Null
      if ($LASTEXITCODE -eq 0) { $ready = $true; break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw "PostgreSQL não respondeu na porta $PgPort. Verifique $pgLog." }
  }

  Write-Host "=== [3/5] Criando banco $PgDb e aplicando schema/seeds ==="
  $env:PGPASSWORD = $PgPass
  try {
    $exists = & $psql -h 127.0.0.1 -p $PgPort -U $PgUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$PgDb';"
    if (("$exists").Trim() -ne "1") {
      & $psql -h 127.0.0.1 -p $PgPort -U $PgUser -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $PgDb;" | Out-Host
      if ($LASTEXITCODE -ne 0) { throw "Falha ao criar banco $PgDb." }
    }

    $dbDir = Join-Path $LakehouseRoot "database"
    & node (Join-Path $PSScriptRoot "generate-pi-catalog-seed.mjs")
    if ($LASTEXITCODE -ne 0) { throw "Falha ao gerar o seed do catálogo PI." }
    foreach ($sqlFile in @("init.sql", "seed.sql", "03-pi-catalog-seed.sql")) {
      $fullSql = Join-Path $dbDir $sqlFile
      if (Test-Path $fullSql) {
        Write-Host "Aplicando $sqlFile..."
        & $psql -h 127.0.0.1 -p $PgPort -U $PgUser -d $PgDb -v ON_ERROR_STOP=1 -f $fullSql | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Falha ao aplicar $sqlFile." }
      }
    }
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    if ($startedHere) {
      Start-Process -FilePath $pgCtl -ArgumentList @("-D", "`"$PgDataDir`"", "stop", "-m", "fast") -WindowStyle Hidden -Wait | Out-Null
    }
  }
}

if (-not $SkipBackendBuild) {
  Write-Host "=== [4/5] Instalando dependências e compilando lakehouse\backend ==="
  Push-Location (Join-Path $LakehouseRoot "backend")
  try {
    npm install --no-audit --no-fund | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "npm install falhou em lakehouse\backend." }
    npm run build | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "npm run build falhou em lakehouse\backend." }
  } finally {
    Pop-Location
  }
} else {
  Write-Host "=== [4/5] Build do backend ignorado (-SkipBackendBuild) ==="
}

if (-not $SkipPythonVenv) {
  Write-Host "=== [5/5] Criando ambiente virtual Python em lakehouse\ingestion\.venv ==="
  $py = Find-Python $PythonExe
  Write-Host "Python: $py"
  $ingDir = Join-Path $LakehouseRoot "ingestion"
  $venvDir = Join-Path $ingDir ".venv"
  if (-not (Test-Path (Join-Path $venvDir "Scripts\python.exe"))) {
    & $py -m venv $venvDir | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Falha ao criar .venv do worker de ingestão." }
  }
  $venvPy = Join-Path $venvDir "Scripts\python.exe"
  $pipOk = $false
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    & $venvPy -m pip install --no-input -r (Join-Path $ingDir "requirements.txt") | Out-Host
    if ($LASTEXITCODE -eq 0) { $pipOk = $true; break }
    Start-Sleep -Seconds 2
  }
  if (-not $pipOk) { throw "Falha ao instalar requirements.txt da ingestão." }
} else {
  Write-Host "=== [5/5] Setup Python ignorado (-SkipPythonVenv) ==="
}

Write-Host ""
Write-Host "Setup nativo Windows concluído com sucesso! Para iniciar localmente execute:"
Write-Host "  npm run lakehouse:start"
