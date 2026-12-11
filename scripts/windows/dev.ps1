param(
    [switch]$Desktop,
    [switch]$Stop,
    [switch]$FreshSession,
    [int]$Port = 8766,
    [string]$HostName = "127.0.0.1"
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))

function Sync-DevSession {
    param([string]$TargetDataDir)

    $targetPrivate = Join-Path $TargetDataDir "private"
    New-Item -ItemType Directory -Force -Path $targetPrivate | Out-Null

    if ($FreshSession) {
        return $null
    }

    # Prefer the freshest authenticated cookie cache from installed Playzi or repo data (read-only copy)
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Playzi\data"),
        (Join-Path $Root "data")
    )

    $bestCookie = $null
    $bestDataDir = $null
    foreach ($dir in $candidates) {
        $priv = Join-Path $dir "private"
        if (!(Test-Path $priv)) { continue }
        foreach ($name in @("cookies_cache.txt", "playzi_browser_cookies.txt")) {
            $f = Get-Item (Join-Path $priv $name) -ErrorAction SilentlyContinue
            if ($f -and $f.Length -gt 200) {
                if (!$bestCookie -or $f.LastWriteTime -gt $bestCookie.LastWriteTime) {
                    $bestCookie = $f
                    $bestDataDir = $dir
                }
            }
        }
    }

    if (!$bestCookie) {
        Write-Host "  Sesion    : sin cookies previas detectadas (inicia sesion desde la UI dev)"
        return $null
    }

    $devCookiesCache = Join-Path $targetPrivate "cookies_cache.txt"
    $devManagedCookies = Join-Path $targetPrivate "playzi_browser_cookies.txt"
    Copy-Item $bestCookie.FullName $devCookiesCache -Force
    Copy-Item $bestCookie.FullName $devManagedCookies -Force

    # Seed state.json once on first dev run so playlists/channels are available without touching prod state
    $srcState = Join-Path $bestDataDir "state.json"
    $dstState = Join-Path $TargetDataDir "state.json"
    if ((Test-Path $srcState) -and !(Test-Path $dstState)) {
        Copy-Item $srcState $dstState -Force
    }

    Write-Host "  Sesion    : copiada (solo lectura) desde $($bestCookie.FullName)"
    return $devCookiesCache
}

if ($Stop) {
    $connections = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Where-Object {
        $_.LocalAddress -eq $HostName -or $_.LocalAddress -eq "0.0.0.0" -or $_.LocalAddress -eq "::"
    }
    if (!$connections) {
        Write-Host "No hay ningun servidor Playzi Dev escuchando en http://$HostName`:$Port"
        exit 0
    }
    $pids = $connections | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($pidValue in $pids) {
        $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
        if ($proc) {
            Write-Host "Deteniendo Playzi Dev PID $pidValue ($($proc.ProcessName))..."
            Stop-Process -Id $pidValue -Force
        }
    }
    Write-Host "Playzi Dev detenido."
    exit 0
}

if ($Desktop) {
    $DevDesktopRoot = Join-Path $Root "data-dev-desktop"
    $DevDesktopData = Join-Path $DevDesktopRoot "data"
    New-Item -ItemType Directory -Force -Path $DevDesktopData, (Join-Path $DevDesktopRoot "media") | Out-Null
    $env:PLAYZI_ROOT = $DevDesktopRoot
    $cookieFile = Sync-DevSession -TargetDataDir $DevDesktopData
    if ($cookieFile) {
        $env:COOKIES_FILE = $cookieFile
    }

    $DevConfig = Join-Path $Root "crates\playzi-desktop\tauri.dev.conf.json"
    Write-Host "Iniciando Playzi Desktop en modo DEV aislado:"
    Write-Host "  Identifier : com.playzi.desktop.dev (perfil WebView2 independiente)"
    Write-Host "  PLAYZI_ROOT: $DevDesktopRoot"
    Set-Location (Join-Path $Root "crates\playzi-desktop")
    cargo tauri dev --config $DevConfig
    exit $LASTEXITCODE
}

# Web / FastAPI Dev Mode (aislado en .venv-dev + data-dev + media-dev + puerto 8766)
$VenvDevDir = Join-Path $Root ".venv-dev"
$VenvDevPython = Join-Path $VenvDevDir "Scripts\python.exe"

if (!(Test-Path $VenvDevPython)) {
    Write-Host "Creando entorno aislado .venv-dev..."
    python -m venv $VenvDevDir
    & $VenvDevPython -m pip install --upgrade pip
    & $VenvDevPython -m pip install -r (Join-Path $Root "requirements.txt")
}

$DataDev = Join-Path $Root "data-dev"
$MediaDev = Join-Path $Root "media-dev"
New-Item -ItemType Directory -Force -Path $DataDev, $MediaDev | Out-Null

$existing = Get-NetTCPConnection -LocalAddress $HostName -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Playzi Dev ya esta corriendo en http://$HostName`:$Port"
    Write-Host "Para detenerlo ejecuta: scripts\windows\dev.ps1 -Stop"
    exit 0
}

$cookieFile = Sync-DevSession -TargetDataDir $DataDev

# Las variables de entorno de proceso tienen prioridad sobre .env (load_dotenv override=False)
$env:PLAYZI_DEV = "1"
$env:APP_HOST = $HostName
$env:APP_PORT = "$Port"
$env:DATA_DIR = $DataDev
$env:MEDIA_ROOT = $MediaDev
$env:STATE_FILE = Join-Path $DataDev "state.json"
if ($cookieFile) {
    $env:COOKIES_FILE = $cookieFile
}

Write-Host "Iniciando Playzi Web en modo DEV aislado:"
Write-Host "  URL       : http://$HostName`:$Port"
Write-Host "  Venv      : $VenvDevDir"
Write-Host "  DATA_DIR  : $DataDev"
Write-Host "  MEDIA_ROOT: $MediaDev"

Set-Location $Root
& $VenvDevPython -m uvicorn backend.main:app --host $HostName --port $Port --reload
