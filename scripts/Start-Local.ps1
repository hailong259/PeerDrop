#Requires -Version 7
[CmdletBinding()]
param(
    [string]$PublicOrigin = 'http://localhost:5173',
    [string]$CertPem,
    [string]$KeyPem,
    [string]$BindAddress,
    [string[]]$StunUrls = @()
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$origin = $null
if (-not [Uri]::TryCreate($PublicOrigin, [UriKind]::Absolute, [ref]$origin) -or
    $origin.Scheme -notin @('http', 'https') -or $PublicOrigin -notmatch '^https?://[^/?#@\\\s]+/?$' -or
    $origin.AbsolutePath -ne '/') { throw 'PublicOrigin must be an HTTP or HTTPS origin.' }
if (-not $BindAddress) {
    $BindAddress = if ($origin.HostNameType -eq [UriHostNameType]::IPv6 -and $origin.IsLoopback) { '::1' }
        elseif ($origin.IsLoopback) { '127.0.0.1' }
        else { '0.0.0.0' }
}
$bindIp = $null
if (-not [System.Net.IPAddress]::TryParse($BindAddress, [ref]$bindIp)) { throw 'BindAddress must be an IP address.' }
foreach ($url in $StunUrls) { if ($url -notmatch '^stuns?:[^\s]+$') { throw 'Only STUN URLs are supported.' } }
$certPath = $null
$keyPath = $null
if ($origin.Scheme -eq 'https') {
    if (-not $CertPem -or -not $KeyPem) { throw 'CertPem and KeyPem are required when PublicOrigin uses HTTPS.' }
    $certPath = (Resolve-Path -LiteralPath $CertPem).Path
    $keyPath = (Resolve-Path -LiteralPath $KeyPem).Path
}
$dotnetName = if ($IsWindows) { 'dotnet.exe' } else { 'dotnet' }
$localDotnet = Join-Path $repoRoot ".dotnet/$dotnetName"
$dotnetRoot = $null
if (Test-Path -LiteralPath $localDotnet) {
    $dotnetPath = $localDotnet
    $dotnetRoot = Split-Path $localDotnet -Parent
}
else {
    $globalDotnet = Get-Command $dotnetName -ErrorAction SilentlyContinue
    if (-not $globalDotnet) {
        throw 'Install .NET SDK 10.0 into .dotnet (see docs/development/local-https.md) or ensure dotnet is on PATH.'
    }
    $dotnetPath = $globalDotnet.Source
}
$npmExe = if ($IsWindows) { 'npm.cmd' } else { 'npm' }
$start = [System.Diagnostics.ProcessStartInfo]::new($dotnetPath)
$start.WorkingDirectory = $repoRoot
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
foreach ($arg in @('run','--no-build','--project','src/server/PeerDrop.Server.csproj','--no-launch-profile')) { $start.ArgumentList.Add($arg) }
if ($dotnetRoot) {
    $start.Environment['DOTNET_ROOT'] = $dotnetRoot
}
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
    try { & $npmExe run dev --workspace '@peerdrop/web' -- --host $BindAddress --port $origin.Port --strictPort; $result = $LASTEXITCODE }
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
