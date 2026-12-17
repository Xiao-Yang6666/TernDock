param([ValidateSet('run','build','test','release')][string]$Action = 'run')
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
if ($Action -eq 'release') {
  Invoke-DockTool 'cargo' @('build','--locked','--release')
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
