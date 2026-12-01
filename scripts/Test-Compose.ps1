#Requires -Version 7
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$runId = [guid]::NewGuid().ToString('N').Substring(0, 12)
$artifactRoot = Join-Path $repoRoot "test-artifacts/compose/$runId"

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command exited with code $LASTEXITCODE." }
}

Push-Location $repoRoot
try {
    Invoke-Checked node @('scripts/prune-test-artifacts.mjs')
    Invoke-Checked docker @('compose','config','--quiet')
    $turnVars = @{
        PEERDROP_TURN_SERVER = 'turn.example.invalid'
        PEERDROP_TURN_SECRET = '0123456789abcdef0123456789abcdef'
        PEERDROP_TURN_EXTERNAL_IP = '203.0.113.10'
    }
    $prevTurnVars = @{}
    foreach ($k in $turnVars.Keys) {
        $prevTurnVars[$k] = [Environment]::GetEnvironmentVariable($k)
        [Environment]::SetEnvironmentVariable($k, $turnVars[$k])
    }
    try {
        Invoke-Checked docker @('compose','-f','compose.yaml','-f','compose.turn.yaml','config','--quiet')
    }
    finally {
        foreach ($k in $turnVars.Keys) { [Environment]::SetEnvironmentVariable($k, $prevTurnVars[$k]) }
    }
    New-Item -ItemType Directory -Path $artifactRoot | Out-Null
    $sourceManifest = Join-Path $artifactRoot 'source-manifest.json'
    Invoke-Checked node @('scripts/write-test-evidence.mjs','capture',$sourceManifest)
    $runnerRaw = & node scripts/prepare-browser-runner.mjs
    if ($LASTEXITCODE -ne 0) { throw "prepare-browser-runner.mjs exited with code $LASTEXITCODE." }
    $runnerMeta = $runnerRaw | ConvertFrom-Json
    $runner = $runnerMeta.tag
    Invoke-Checked docker @('build','--build-arg',"PLAYWRIGHT_VERSION=$($runnerMeta.playwright)",'--build-arg',"SDK_SHA512=$($runnerMeta.sdkSha512)",'--tag',$runner,'.cache/runner/docker')

    $certificateDir = Join-Path $artifactRoot 'certs'
    New-Item -ItemType Directory -Path $certificateDir | Out-Null
    Invoke-Checked docker @('run','--rm','--mount',"type=bind,source=$certificateDir,target=/certs",
        '--mount',"type=bind,source=$repoRoot,target=/workspace,readonly",$runner,'bash',
        '/workspace/scripts/run-compose-browser.sh','certs')

    $variables = @('PEERDROP_HOST_PORT','PeerDrop__PublicOrigin','PEERDROP_CERT_DIR')
    $previous = @{}
    foreach ($variable in $variables) { $previous[$variable] = [Environment]::GetEnvironmentVariable($variable) }
    try {
        $env:PEERDROP_HOST_PORT = '0'
        $env:PEERDROP_CERT_DIR = $certificateDir
        foreach ($mode in @('http','https','lan')) {
            $project = "peerdrop-$runId-$mode"
            $profile = @('compose','--project-name',$project,'-f','compose.yaml')
            if ($mode -eq 'https') { $profile += @('-f','compose.https.yaml') }
            $env:PeerDrop__PublicOrigin = switch ($mode) {
                'http' { 'http://localhost:8080' }
                'https' { 'https://localhost:8080' }
                'lan' { 'http://peerdrop:8080' }
            }
            try {
                Invoke-Checked docker ($profile + @('up','--detach','--build','--wait'))
                $service = & docker @profile ps -q peerdrop
                if ($LASTEXITCODE -ne 0 -or !$service) { throw 'Compose service container is missing.' }
                $healthStatus = (& docker inspect --format '{{.State.Health.Status}}' $service).Trim()
                if ($healthStatus -ne 'healthy') { throw "Compose service container health status is '$healthStatus', expected 'healthy'." }
                $network = if ($mode -eq 'lan') { "${project}_default" } else { "container:$service" }
                Invoke-Checked docker @('run','--rm','--init','--shm-size=1g','--network',$network,
                    '--mount',"type=bind,source=$repoRoot,target=/workspace,readonly",
                    '--mount',"type=bind,source=$artifactRoot,target=/compose-evidence",
                    '--env',"PEERDROP_COMPOSE_ORIGIN=$env:PeerDrop__PublicOrigin",
                    $runner,'bash','/workspace/scripts/run-compose-browser.sh',$mode)
            }
            finally {
                & docker @profile logs --no-color | Set-Content -LiteralPath (Join-Path $artifactRoot "$mode-service.log")
                & docker @profile down --volumes --remove-orphans --rmi local
                if ($LASTEXITCODE -ne 0) { throw "Could not clean up Compose project $project." }
            }
        }
    }
    finally {
        foreach ($variable in $variables) { [Environment]::SetEnvironmentVariable($variable, $previous[$variable]) }
        foreach ($file in @('ca.key','localhost.key','localhost.csr','leaf.ext','ca.srl')) {
            $target = Join-Path $certificateDir $file
            if (Test-Path -LiteralPath $target -PathType Leaf) { [System.IO.File]::Delete($target) }
        }
    }
    Invoke-Checked node @('scripts/write-test-evidence.mjs','verify',$sourceManifest)
    Write-Output "Compose evidence saved in $artifactRoot"
}
finally { Pop-Location }
