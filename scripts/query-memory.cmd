@echo off
rem Query the Parallax memory database (read-only). Runs with or without the app open.
rem
rem   scripts\query-memory.cmd                 all active memories
rem   scripts\query-memory.cmd <keyword>       content contains keyword
rem   scripts\query-memory.cmd --kind fact     filter by kind
rem   scripts\query-memory.cmd --all           include superseded / stale
rem   scripts\query-memory.cmd --sql "select ..."
rem   scripts\query-memory.cmd --help
setlocal
chcp 65001 >nul

where node >nul 2>nul
if errorlevel 1 (
  echo [query-memory] Node.js not found. Install Node 22+ or add it to PATH.
  pause
  exit /b 1
)

node "%~dp0query-memory.mjs" %*
set "CODE=%ERRORLEVEL%"

rem Pause when double-clicked (no arguments) or when a run failed.
if "%~1"=="" pause
if not "%CODE%"=="0" if not "%~1"=="" pause
exit /b %CODE%
