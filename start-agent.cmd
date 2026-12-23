@echo off
rem Starts the PC Monitor agent. Keep this window open while you use the tablet app.
title PC Monitor agent
node "%~dp0agent\server.js"
pause
