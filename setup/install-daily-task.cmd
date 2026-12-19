@echo off
rem Turns on the automatic night run (from 08:00, from 2026-12-05) and the office start at sign-in. See D-071, D-077.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\install-daily-task.ps1"
