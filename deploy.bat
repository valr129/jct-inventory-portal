@echo off
title JCT Portal — One-Click Deploy (GitHub + Cloudflare)
cd /d "%~dp0"

echo ============================================================
echo   JCT Inventory ^& Sales Control — Auto Deployer
echo ============================================================
echo.

set "MSG=Update JCT Portal"
set /p "USER_MSG=Optional update note (press Enter for 'Update JCT Portal'): "
if not "%USER_MSG%"=="" set "MSG=%USER_MSG%"

echo.
echo [1/2] Saving changes to GitHub...
git add .
git add -f jct-config.js
git commit -m "%MSG%"
git push origin main

echo.
echo [2/2] Publishing live to Cloudflare Pages (jct-portal)...
call npx.cmd wrangler pages deploy . --project-name jct-portal --commit-dirty=true

echo.
echo ============================================================
echo   DONE! Both GitHub and Cloudflare Pages are now updated.
echo   Press Ctrl + Shift + R in your browser to see changes.
echo ============================================================
pause