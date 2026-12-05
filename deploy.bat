@echo off
setlocal
title JCT Portal - One-Click Deploy (GitHub + Cloudflare)
cd /d "%~dp0"

echo ============================================================
echo   JCT Inventory ^& Sales Control - Auto Deployer
echo ============================================================
echo.

set "MSG=Update JCT Portal"
set "USER_MSG="
set /p "USER_MSG=Optional update note (press Enter for 'Update JCT Portal'): "
set "TRIMMED=%USER_MSG: =%"
if not "%TRIMMED%"=="" set "MSG=%USER_MSG%"

echo.
echo [1/3] Saving changes to GitHub...
git add .
git add -f jct-config.js
git commit -m "%MSG%"
git push origin main

echo.
echo [2/3] Staging public files only...
set "STAGE=%TEMP%\jct-portal-deploy"
if exist "%STAGE%" rmdir /s /q "%STAGE%"
mkdir "%STAGE%" >nul
robocopy "." "%STAGE%" /E /NFL /NDL /NJH /NJS /NP /XD .git .wrangler node_modules supabase .vercel /XF README.md build.js deploy.bat .env.example vercel.json .gitignore AGENTS.md wrangler.toml >nul
if errorlevel 8 (
  echo Staging failed - nothing was published.
  pause
  exit /b 1
)

echo.
echo [3/3] Publishing live to Cloudflare Pages (jct-portal)...
call npx.cmd wrangler pages deploy "%STAGE%" --project-name jct-portal --branch main --commit-dirty=true

echo.
echo ============================================================
echo   DONE! Both GitHub and Cloudflare Pages are now updated.
echo   Press Ctrl + Shift + R in your browser to see changes.
echo ============================================================
pause
