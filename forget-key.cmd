@echo off
rem Removes the stored live text-run key from Windows Credential Manager. The next start-live.cmd asks for it again.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ". '%~dp0scripts\capy-credential.ps1'; if (Remove-CapyStoredKey) { 'Stored key removed.' } else { 'No stored key was found.' }; Read-Host 'Press Enter to close' | Out-Null"
