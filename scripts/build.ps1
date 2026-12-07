# Build Nexus Switcher (Rust / Tauri v2) via pure ASCII staging outside OneDrive
$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$distDir = Join-Path $rootDir "dist"
$stageDir = Join-Path $env:LOCALAPPDATA "nexus-switcher-rust-stage"
$targetDir = Join-Path $env:LOCALAPPDATA "nexus-switcher-rust-target"

New-Item -ItemType Directory -Force -Path $distDir, $stageDir, $targetDir | Out-Null
$env:CARGO_TARGET_DIR = $targetDir

Write-Host "[1/3] Staging sources to ASCII directory: $stageDir"
foreach ($sub in @("ui", "src-tauri")) {
    $src = Join-Path $rootDir $sub
    $dst = Join-Path $stageDir $sub
    robocopy $src $dst /MIR /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $sub with exit $LASTEXITCODE" }
}
$global:LASTEXITCODE = 0

Write-Host "[2/3] Building Rust/Tauri v2 release binary & NSIS installer..."
$stageTauri = Join-Path $stageDir "src-tauri"
Push-Location $stageTauri
try {
    npx --yes @tauri-apps/cli@2 build --bundles nsis
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Tauri CLI NSIS bundle failed, falling back to cargo build --release"
        cargo build --release
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
} finally {
    Pop-Location
}

$stageLock = Join-Path $stageTauri "Cargo.lock"
if (Test-Path $stageLock) {
    Copy-Item -Force $stageLock (Join-Path $rootDir "src-tauri\Cargo.lock")
}

Write-Host "[3/3] Copying outputs to $distDir"
# Remove older NSIS setup installers before copying the freshly built version
Get-ChildItem -LiteralPath $distDir -Filter "*_x64-setup.exe" -ErrorAction SilentlyContinue | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
}
$exeSrc = Join-Path $targetDir "release\nexus-switcher.exe"
if (Test-Path $exeSrc) {
    Copy-Item -Force $exeSrc (Join-Path $distDir "Nexus Switcher.exe")
}
$nsisDir = Join-Path $targetDir "release\bundle\nsis"
if (Test-Path $nsisDir) {
    $latestNsis = Get-ChildItem -LiteralPath $nsisDir -Filter "*_x64-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latestNsis) {
        Copy-Item -Force -LiteralPath $latestNsis.FullName -Destination (Join-Path $distDir $latestNsis.Name)
        Get-ChildItem -LiteralPath $nsisDir -Filter "*_x64-setup.exe" | Where-Object { $_.FullName -ne $latestNsis.FullName } | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "`nBuild finished! Latest outputs in $distDir :"
Get-ChildItem $distDir -Filter "*.exe" | Sort-Object LastWriteTime -Descending | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
