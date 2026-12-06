@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "PORT=8000"
set "URL=http://127.0.0.1:%PORT%"

netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul 2>&1
if %errorlevel%==0 (
    echo Servidor ja ativo em %URL%. Abrindo nova aba no navegador...
    start "" "%URL%"
    exit /b 0
)

set "PY_CMD="
where python >nul 2>&1
if %errorlevel%==0 (
    set "PY_CMD=python"
) else (
    where py >nul 2>&1
    if %errorlevel%==0 set "PY_CMD=py -3"
)

if "%PY_CMD%"=="" (
    echo [ERRO] Python nao encontrado no PATH. Instale o Python 3 ou adicione ao PATH.
    pause
    exit /b 1
)

echo Iniciando servidor HTTP local em %URL% ...
echo Feche esta janela ou pressione Ctrl+C para encerrar o servidor.
start "" /b cmd /c "ping -n 2 127.0.0.1 >nul && start http://127.0.0.1:%PORT%"
%PY_CMD% serve.py %PORT%
