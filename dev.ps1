param([ValidateSet('run','build','test','release','package')][string]$Action = 'run')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
function Invoke-DockTool {
  param([string]$Tool, [string[]]$Arguments)
  & $Tool @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Tool exited with $LASTEXITCODE" }
}
# Optional portable Rust/MinGW installation used on our Windows development host.
# Standard Rust/MSVC installations need none of these overrides.
if (!(Get-Command cargo.exe -ErrorAction SilentlyContinue) -and (Test-Path 'D:\DevCache\cargo\bin\cargo.exe')) {
  $env:CARGO_HOME='D:\DevCache\cargo'
  $env:RUSTUP_HOME='D:\DevCache\rustup'
  $env:Path="$env:CARGO_HOME\bin;$env:Path"
}
$gnu = (rustc -vV | Select-String 'host: .*windows-gnu')
$mingw = 'D:\DevCache\mingw64'
if ($gnu -and (Test-Path "$mingw\bin\gcc.exe")) {
  $env:Path="$mingw\bin;$env:Path"
  $gccLib = (Split-Path -Parent (gcc -print-libgcc-file-name)).Replace('\','/')
  $tools = (New-Item -Force -ItemType Directory -Path 'target/gcc-tools').FullName.Replace('\','/')
  $lld = "$(rustc --print sysroot)\lib\rustlib\x86_64-pc-windows-gnu\bin\rust-lld.exe"
  Copy-Item "$mingw\bin\*.dll","$mingw\bin\as.exe","$gccLib\*.exe","$gccLib\liblto_plugin.dll" $tools -Force
  Copy-Item -LiteralPath $lld -Destination "$tools/ld.exe" -Force
  $env:CC='gcc'
  $env:GCC_EXEC_PREFIX="$tools/"
  $env:LIBRARY_PATH="$gccLib/"
  $env:C_INCLUDE_PATH="$gccLib/include"
  $env:CFLAGS="-B$tools/"
  $env:RUSTFLAGS="-C link-arg=-B$tools/"
}
if (!(Test-Path 'node_modules/esbuild')) { Invoke-DockTool 'npm.cmd' @('ci') }
Invoke-DockTool 'node' @('build.mjs')
if ($Action -in 'release','package') {
  Invoke-DockTool 'cargo' @('build','--locked','--release')
  if ($Action -eq 'package') {
    if (!(rustc -vV | Select-String 'host: x86_64-pc-windows-')) { throw 'Windows x64 packaging requires an x64 Windows Rust host.' }
    $version = (Get-Content -LiteralPath 'tauri.conf.json' -Raw | ConvertFrom-Json).version
    $bundle = "TernDock-$version-windows-x64"
    $output = "release/$bundle"
    $installer = "TernDock_${version}_x64-setup.exe"
    $bundleArgs = @('bundle','--ci','--bundles','nsis')
    $config = @{ bundle = @{createUpdaterArtifacts = [bool]$env:TAURI_SIGNING_PRIVATE_KEY} }
    if ($gnu) {
      $config.bundle.resources = @{LICENSE='LICENSE'; NOTICE='NOTICE'; 'target/release/WebView2Loader.dll'='WebView2Loader.dll'}
    }
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'target/bundle-windows.json'), ($config | ConvertTo-Json -Depth 5))
    $bundleArgs += @('--config','target/bundle-windows.json')
    Invoke-DockTool '.\node_modules\.bin\tauri.cmd' $bundleArgs
    New-Item -ItemType Directory -Force -Path $output | Out-Null
    Copy-Item -LiteralPath "target/release/bundle/nsis/$installer" -Destination 'release' -Force
    if ($env:TAURI_SIGNING_PRIVATE_KEY) {
      Copy-Item -LiteralPath "target/release/bundle/nsis/$installer.sig" -Destination 'release' -Force
    }
    Copy-Item -LiteralPath 'target/release/terndock.exe' -Destination "$output/TernDock.exe" -Force
    if ($gnu) { Copy-Item -LiteralPath 'target/release/WebView2Loader.dll' -Destination $output -Force }
    Copy-Item -LiteralPath 'README.md','LICENSE','NOTICE','plugins' -Destination $output -Recurse -Force
    Compress-Archive -LiteralPath $output -DestinationPath "release/$bundle.zip" -Force
    Get-FileHash -Algorithm SHA256 -LiteralPath "release/$bundle.zip","release/$installer" |
      ForEach-Object { "$($_.Hash)  $(Split-Path -Leaf $_.Path)" } |
      Set-Content -Encoding ascii -LiteralPath "release/TernDock-$version-SHA256.txt"
  }
  return
}
Invoke-DockTool 'cargo' @('build','--locked')
if ($Action -eq 'run') { & .\target\debug\terndock.exe }
if ($Action -eq 'test') {
  Invoke-DockTool 'node' @('tests/ui.mjs')
  Invoke-DockTool 'cargo' @('test','--locked','--no-run','--bin','terndock')
  if ($gnu) {
    Get-ChildItem 'target/debug/build/terndock' -Recurse -Filter 'terndock-*.exe' | ForEach-Object {
      Copy-Item -LiteralPath 'target/debug/WebView2Loader.dll' -Destination $_.DirectoryName -Force
    }
  }
  Invoke-DockTool 'cargo' @('test','--locked','--bin','terndock')
  New-Item -ItemType Directory -Force 'target/smoke' | Out-Null
  $rustArgs = @('--edition','2024','tests/fake-cli.rs','-o','target/smoke/codex.exe')
  if ($tools) { $rustArgs += @('-C',"link-arg=-B$tools/") }
  Invoke-DockTool 'rustc' $rustArgs
  foreach ($tool in 'claude','agy') { Copy-Item 'target/smoke/codex.exe' "target/smoke/$tool.exe" -Force }
  Invoke-DockTool 'node' @('tests/desktop.mjs')
}
