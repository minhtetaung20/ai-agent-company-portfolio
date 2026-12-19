@echo off
rem Puts the AI Agents Company icon on the desktop and in the Start menu. See docs\DECISIONS.md D-049.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\install-app.ps1"
