@echo off
title Youtube Extractor - Desinstallation
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0programme\installer.ps1" -Action desinstaller
