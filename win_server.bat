@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo === Mini Mart Backend Quick Start ===

if not exist ".env" (
    echo [ERROR] Khong tim thay file .env trong thu muc du an.
    pause
    exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Chua cai Node.js.
    pause
    exit /b 1
)

where docker >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Chua cai Docker.
    pause
    exit /b 1
)

docker info >nul 2>&1
if not errorlevel 1 goto docker_ready

echo [INFO] Dang mo Docker Desktop...
if not exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" (
    echo [ERROR] Vui long mo Docker Desktop truoc khi chay.
    pause
    exit /b 1
)
start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
set /a _tries=0
:wait_docker
timeout /t 2 /nobreak >nul
docker info >nul 2>&1
if not errorlevel 1 goto docker_ready
set /a _tries+=1
if %_tries% GEQ 45 (
    echo [ERROR] Het thoi gian cho Docker Desktop khoi dong.
    pause
    exit /b 1
)
goto wait_docker
:docker_ready

echo [1/4] Kiem tra cong va khoi dong PostgreSQL, Redis...
powershell -NoProfile -Command "$compose = Get-Content 'docker-compose.yml' -Raw; $envText = Get-Content '.env' -Raw; $changed = $false; foreach ($s in @(@{name='minimart-postgres'; inPort=5432; label='PostgreSQL'; envKey='DB_PORT'; url=$true}, @{name='minimart-redis'; inPort=6379; label='Redis'; envKey='REDIS_PORT'; url=$false})) { if ($compose -notmatch ('127\.0\.0\.1:(\d+):' + $s.inPort)) { continue }; $p = [int]$Matches[1]; $bound = ((docker port $s.name $s.inPort 2>$null) -replace '.*:(\d+)$','$1' | Select-Object -First 1); if ($bound -eq \"$p\") { continue }; $busy = [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue); if (-not $busy) { continue }; $np = $p + 1; while (Get-NetTCPConnection -LocalPort $np -State Listen -ErrorAction SilentlyContinue) { $np++ }; Write-Host \"[INFO] Cong $($s.label) $p dang ban, tu dong doi sang $np\"; $compose = $compose -replace ('127\.0\.0\.1:' + $p + ':' + $s.inPort), ('127.0.0.1:' + $np + ':' + $s.inPort); $envText = $envText -replace ('(?m)^' + $s.envKey + '=\d+'), ($s.envKey + '=' + $np); if ($s.url) { $envText = $envText -replace ('(?m)^(DATABASE_URL=.*@127\.0\.0\.1:)' + $p + '(/)'), ('${1}' + $np + '${2}') }; $changed = $true }; if ($changed) { $utf8 = New-Object System.Text.UTF8Encoding($false); [System.IO.File]::WriteAllText((Resolve-Path 'docker-compose.yml'), $compose, $utf8); [System.IO.File]::WriteAllText((Resolve-Path '.env'), $envText, $utf8) }"
if errorlevel 1 goto fail

docker compose up -d --wait postgres redis
if errorlevel 1 goto fail

if not exist "node_modules" (
    echo [2/4] Cai dat dependencies...
    call npm.cmd ci
    if errorlevel 1 goto fail
) else (
    echo [2/4] Da co node_modules, bo qua npm ci.
)

echo [3/4] Chay migration va seed...
call npm.cmd run migrate
if errorlevel 1 goto fail
call npm.cmd run seed
if errorlevel 1 goto fail

echo [4/4] Khoi dong server va mo Swagger tren Chrome...
set "APP_PORT=3000"
for /f "tokens=2 delims==" %%a in ('findstr /b /c:"PORT=" .env') do set "APP_PORT=%%a"
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue) { Write-Host '[ERROR] Cong backend %APP_PORT% dang ban (co the server dang chay san). Khong tu doi de tranh lech URL voi FE.'; exit 1 }"
if errorlevel 1 (
    pause
    exit /b 1
)
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 3; try { Start-Process chrome 'http://localhost:%APP_PORT%/api-docs/' -ErrorAction Stop } catch { Start-Process 'http://localhost:%APP_PORT%/api-docs/' }"
call npm.cmd start
goto end

:fail
echo.
echo [ERROR] Khoi dong that bai. Xem loi phia tren.
pause
exit /b 1

:end
pause
