@echo off
if exist "%~dp0dist\packages\mcp-cli\src\cli.js" (
  node --no-warnings "%~dp0dist\packages\mcp-cli\src\cli.js" %*
) else (
  node --no-warnings "%~dp0packages\mcp-cli\src\cli.ts" %*
)
