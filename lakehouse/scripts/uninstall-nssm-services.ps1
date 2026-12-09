<#
.SYNOPSIS
  Para e remove os serviços Windows do Lakehouse (LakehouseIngestion, LakehouseBackend, LakehousePostgres).
  Não apaga os dados em lakehouse\data\.
#>
param(
  [string]$AppRoot = "",
  [string]$PostgresBin = ""
)

$ErrorActionPreference = "Continue"

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Execute este script em um PowerShell aberto como Administrador."
}

if (-not $AppRoot) {
  $AppRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
}

$nssm = Join-Path $AppRoot "nssm.exe"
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

foreach ($svc in @("LakehouseIngestion", "LakehouseBackend")) {
  if (Get-Service -Name $svc -ErrorAction SilentlyContinue) {
    Write-Host "Parando e removendo $svc..."
    Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue
    & $nssm remove $svc confirm
  }
}

if (Get-Service -Name "LakehousePostgres" -ErrorAction SilentlyContinue) {
  Write-Host "Parando e removendo LakehousePostgres..."
  Stop-Service -Name "LakehousePostgres" -Force -ErrorAction SilentlyContinue
  if ($pgCtl) {
    & $pgCtl unregister -N "LakehousePostgres"
  } else {
    & sc.exe delete LakehousePostgres | Out-Null
  }
}

Write-Host "Serviços do Lakehouse removidos com sucesso (dados em lakehouse\data preservados)."
