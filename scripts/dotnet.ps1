$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$localDotnet = Join-Path $repoRoot '.dotnet/dotnet.exe'
if (-not (Test-Path -LiteralPath $localDotnet)) { throw 'Run the documented local toolchain setup first; .NET SDK 10.0.115 is required.' }
$env:DOTNET_ROOT = Split-Path $localDotnet -Parent
& $localDotnet @args
exit $LASTEXITCODE
