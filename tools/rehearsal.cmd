@echo off
rem Rehearsal (D-077): the whole night run from plan to phone packages in a throwaway copy. No paid call, no real data touched.
set "PATH=%LOCALAPPDATA%\nodejs-v24;%PATH%"
node --experimental-strip-types --no-warnings "%~dp0..\company\src\rehearsal.ts"
pause
