@echo off
rem Makes the free test voice for the newest storyboard and redoes its draft video (see docs\DECISIONS.md D-062).
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0..\scripts\make-voice.ps1"
