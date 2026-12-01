#Requires -Version 7
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$dotnetName = if ($IsWindows) { 'dotnet.exe' } else { 'dotnet' }
$localDotnet = Join-Path $repoRoot ".dotnet/$dotnetName"
if (Test-Path -LiteralPath $localDotnet) {
    $env:DOTNET_ROOT = Split-Path $localDotnet -Parent
    $dotnetCmd = $localDotnet
}
else {
    $globalDotnet = Get-Command $dotnetName -ErrorAction SilentlyContinue
    if (-not $globalDotnet) {
        throw 'Install .NET SDK 10.0 into .dotnet (see docs/development/local-https.md) or ensure dotnet is on PATH.'
    }
    $dotnetCmd = $globalDotnet.Source
}
& $dotnetCmd @args
exit $LASTEXITCODE
