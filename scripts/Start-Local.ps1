[CmdletBinding()]
param(
    [string]$PublicOrigin = 'https://localhost:5173',
    [Parameter(Mandatory)][string]$CertPem,
    [Parameter(Mandatory)][string]$KeyPem,
    [string[]]$StunUrls = @()
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$origin = [Uri]$PublicOrigin
if ($origin.Scheme -ne 'https' -or $origin.AbsolutePath -ne '/' -or $origin.Query -or $origin.Fragment -or $origin.UserInfo) { throw 'PublicOrigin must be an HTTPS origin.' }
foreach ($url in $StunUrls) { if ($url -notmatch '^stuns?:[^\s]+$') { throw 'Only STUN URLs are supported.' } }
$certPath = (Resolve-Path -LiteralPath $CertPem).Path
$keyPath = (Resolve-Path -LiteralPath $KeyPem).Path
$dotnetPath = Join-Path $repoRoot '.dotnet/dotnet.exe'
if (-not (Test-Path -LiteralPath $dotnetPath)) { throw 'Install SDK 10.0.115 into .dotnet first; see docs/development/local-https.md.' }
$start = [System.Diagnostics.ProcessStartInfo]::new($dotnetPath)
$start.WorkingDirectory = $repoRoot
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
foreach ($arg in @('run','--no-build','--project','src/server/PeerDrop.Server.csproj','--no-launch-profile')) { $start.ArgumentList.Add($arg) }
$start.Environment['DOTNET_ROOT'] = Split-Path $dotnetPath -Parent
$start.Environment['PeerDrop__PublicOrigin'] = $origin.GetLeftPart([UriPartial]::Authority)
$start.Environment['ASPNETCORE_URLS'] = 'http://127.0.0.1:5080'
for ($i=0; $i -lt $StunUrls.Count; $i++) { $start.Environment["PeerDrop__StunUrls__$i"] = $StunUrls[$i] }
$backend = [System.Diagnostics.Process]::Start($start)
$priorCert = $env:PEERDROP_CERT_PEM
$priorKey = $env:PEERDROP_KEY_PEM
$priorBackend = $env:PEERDROP_BACKEND_URL
try {
    $env:PEERDROP_CERT_PEM = $certPath
    $env:PEERDROP_KEY_PEM = $keyPath
    $env:PEERDROP_BACKEND_URL = 'http://127.0.0.1:5080'
    Push-Location $repoRoot
    try { & npm.cmd run dev --workspace '@peerdrop/web' -- --port $origin.Port --strictPort; $result = $LASTEXITCODE }
    finally { Pop-Location }
}
finally {
    if (-not $backend.HasExited) { $backend.Kill($true); $backend.WaitForExit() }
    $backend.Dispose()
    $env:PEERDROP_CERT_PEM = $priorCert
    $env:PEERDROP_KEY_PEM = $priorKey
    $env:PEERDROP_BACKEND_URL = $priorBackend
}
exit $result
