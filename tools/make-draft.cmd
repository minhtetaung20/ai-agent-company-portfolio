@echo off
rem Puts the newest storyboard together as a draft video (see docs\DECISIONS.md D-058).
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0..\scripts\make-draft.ps1"
