# GitHub-hosted Windows runners include Edge, but WebView2 is a separate runtime.
$ErrorActionPreference = 'Stop'
function Get-DockWebViewVersion {
  foreach ($path in @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients', 'HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients')) {
    $version = Get-ItemPropertyValue -LiteralPath "$path\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -Name pv -ErrorAction SilentlyContinue
    if ($version -and $version -ne '0.0.0.0') {return $version}
  }
}
if (!(Get-DockWebViewVersion)) {
  $installer = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
  Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $installer -MaximumRetryCount 3
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
    throw 'Unexpected WebView2 installer signature'
  }
  $proc = Start-Process -FilePath $installer -ArgumentList '/silent','/install' -PassThru -Wait -WindowStyle Hidden
  if (!(Get-DockWebViewVersion)) {throw "WebView2 installation failed ($($proc.ExitCode))"}
}
Write-Host "WebView2 $(Get-DockWebViewVersion)"
