@echo off
setlocal
pushd "%~dp0" || exit /b 1

if not "%~2"=="" goto usage
if "%~1"=="" goto start
if /i "%~1"=="start" goto start
if /i "%~1"=="stop" goto stop
if /i "%~1"=="status" goto status
if /i "%~1"=="logs" goto logs
goto usage

:start
docker compose up --build --wait
if errorlevel 1 goto finish
for /f "delims=" %%A in ('docker compose port fronycanvas 5001') do echo FronyCanvas: http://%%A
goto finish

:stop
docker compose stop
goto finish

:status
docker compose ps
goto finish

:logs
docker compose logs --tail 100
goto finish

:usage
echo Usage: %~nx0 [start^|stop^|status^|logs] 1>&2
popd
exit /b 2

:finish
set "result=%errorlevel%"
popd
exit /b %result%
