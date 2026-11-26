@echo off
rem ============================================================================
rem  Auto-RoK Scheduler launcher
rem  Double-click this to open the app without hunting through build folders.
rem  Works from the repo root (finds the built/published exe) and, if copied
rem  next to a published exe, launches that. Falls back to `dotnet run`.
rem
rem  It launches the NEWEST exe it can find, not the first one. Picking the
rem  first used to mean a months-old publish folder quietly beat the build you
rem  just made -- and an older build drops any config.json field it does not
rem  know about, so settings appear not to save.
rem ============================================================================
setlocal
set "HERE=%~dp0"
set "APP=AutoRokScheduler"

set "C1=%HERE%%APP%.exe"
set "C2=%HERE%%APP%\bin\Release\net10.0-windows\win-x64\publish\%APP%.exe"
set "C3=%HERE%%APP%\bin\Release\net10.0-windows\%APP%.exe"
set "C4=%HERE%%APP%\bin\Debug\net10.0-windows\%APP%.exe"

rem A published exe next to this launcher (a release zip) is always the intended one.
if exist "%C1%" (
    start "" "%C1%"
    goto :eof
)

rem Otherwise pick whichever build folder holds the most recent exe.
set "NEWEST="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command ^
    "@('%C2%','%C3%','%C4%') | Where-Object { Test-Path $_ } | Get-Item | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName"`) do set "NEWEST=%%P"

if defined NEWEST (
    start "" "%NEWEST%"
    goto :eof
)

rem Nothing built yet -- run from source (needs the .NET SDK)
echo No built app found. Building and running from source (requires .NET 10 SDK)...
where dotnet >nul 2>nul
if errorlevel 1 (
    echo.
    echo ERROR: 'dotnet' is not on your PATH and no built app was found.
    echo Install the .NET 10 SDK, or download a release from the Releases page.
    echo.
    pause
    goto :eof
)
dotnet run --project "%HERE%%APP%\%APP%.csproj" -c Release
endlocal
