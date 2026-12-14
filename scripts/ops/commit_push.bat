@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0..\.."

set "MSG=%~1"
if "%MSG%"=="" set /p MSG=Mensagem do commit: 
if "%MSG%"=="" (
  echo Mensagem vazia. Abortando.
  pause
  exit /b 1
)

echo.
echo === Status ===
git status -s
echo.

git add -A
git reset -q -- "*.rar" "*.xlsx" 2>nul

git diff --cached --quiet
if errorlevel 1 (
  git commit -m "%MSG%"
  if errorlevel 1 (
    echo Falha no commit.
    pause
    exit /b 1
  )
) else (
  echo Nada para commitar. Seguindo para o push.
)

set "PUSH_FAILED=0"
echo.
echo === Push GitHub (origin) ===
git push origin main
if errorlevel 1 (
  echo [ERRO] Push para origin falhou.
  set "PUSH_FAILED=1"
)

echo.
echo === Push Gitea (internal) ===
git push internal main
if errorlevel 1 (
  echo [ERRO] Push para internal falhou.
  set "PUSH_FAILED=1"
)

echo.
if "%PUSH_FAILED%"=="1" (
  echo Finalizado com falha no envio.
) else (
  echo Concluido.
)
pause
exit /b %PUSH_FAILED%
