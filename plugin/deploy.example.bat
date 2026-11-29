@echo off
rem Copies the built plugin into an Obsidian vault.
rem
rem   1. Replace VAULT below with the path to your vault (the folder that
rem      contains the .obsidian directory).
rem   2. Run "npm run build" first: it produces main.js.
rem   3. Run this file.

set "PLUGIN_DIR=%~dp0"
set "VAULT=C:\Path\To\YourVault"
set "TARGET=%VAULT%\.obsidian\plugins\audio-notes-obsidian"

if not exist "%TARGET%" mkdir "%TARGET%"

copy /y "%PLUGIN_DIR%main.js" "%TARGET%\main.js"
copy /y "%PLUGIN_DIR%styles.css" "%TARGET%\styles.css"
copy /y "%PLUGIN_DIR%manifest.json" "%TARGET%\manifest.json"
copy /y "%PLUGIN_DIR%versions.json" "%TARGET%\versions.json"

echo Deployed to %TARGET%
pause
