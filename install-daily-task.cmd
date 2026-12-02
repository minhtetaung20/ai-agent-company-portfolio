@echo off
rem Turns on the automatic night run (Windows Task Scheduler), every day at 20:00 from 2026-12-05. See D-071.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-daily-task.ps1"
