@echo off
title hermes sender
where node >nul 2>nul
if errorlevel 1 (
    echo Node.js non trovato. Avvia hermes sender dal collegamento installato oppure installa Node.js 26 per lo sviluppo.
    pause
    exit /b 1
)
node "%~dp0launcher.mjs"
