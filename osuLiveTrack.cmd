@echo off
rem osuLiveTrack: double-click to start (Windows).
rem Installs dependencies on first run, builds, starts the server, and opens the dashboard
rem until you have entered your osu! credentials. Keep this window open while streaming.
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo osuLiveTrack needs Node.js 20 or newer: https://nodejs.org/
  pause
  exit /b 1
)
node scripts\launch.mjs %*
if errorlevel 1 (
  echo osuLiveTrack stopped with an error ^(see above^).
  pause
  exit /b 1
)
