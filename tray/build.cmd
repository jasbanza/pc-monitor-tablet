@echo off
rem Builds the tray app and the agent's helpers (foreground window, counter
rem sampler, running apps, GPU fans) with the C# compiler that ships with Windows.
set CSC="%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize

%CSC% /target:winexe /out:"%~dp0PcMonitorTray.exe" ^
  /r:System.Windows.Forms.dll /r:System.Drawing.dll ^
  "%~dp0PcMonitorTray.cs" || exit /b 1

%CSC% /target:exe /out:"%~dp0..\agent\foreground.exe" "%~dp0..\agent\Foreground.cs" || exit /b 1

%CSC% /target:exe /out:"%~dp0..\agent\sampler.exe" "%~dp0..\agent\Sampler.cs" || exit /b 1

%CSC% /target:exe /out:"%~dp0..\agent\tasks.exe" "%~dp0..\agent\Tasks.cs" || exit /b 1

%CSC% /target:exe /platform:x64 /out:"%~dp0..\agent\gpufans.exe" "%~dp0..\agent\GpuFans.cs"
