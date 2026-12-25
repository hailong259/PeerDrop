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
    Invoke-Checked docker @('build','--build-arg',"PLAYWRIGHT_VERSION=$($runnerMeta.playwright)",'--build-arg',"DOTNET_SDK_IMAGE=$($runnerMeta.sdkImage)",'--tag',$runner,'.cache/runner/docker')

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

        # TURN overlay smoke: start the real coturn with the hardened (read-only, cap-dropped) settings and
        # check that private and IPv4-mapped private peers are refused while a public peer is relayed.
        $turnProject = "peerdrop-$runId-turn"
        $noHostPorts = Join-Path $artifactRoot 'turn-no-host-ports.yaml'
        Set-Content -LiteralPath $noHostPorts -Value "services:`n  coturn:`n    ports: !reset []`n"
        $turnProfile = @('compose','--project-name',$turnProject,'-f','compose.yaml','-f','compose.turn.yaml','-f',$noHostPorts)
        $env:PeerDrop__PublicOrigin = 'http://localhost:8080'
        foreach ($k in $turnVars.Keys) { [Environment]::SetEnvironmentVariable($k, $turnVars[$k]) }
        try {
            Invoke-Checked docker ($turnProfile + @('up','--detach','--build','--wait'))
            $service = & docker @turnProfile ps -q peerdrop
            if ($LASTEXITCODE -ne 0 -or !$service) { throw 'TURN profile: peerdrop container is missing.' }
            $healthStatus = (& docker inspect --format '{{.State.Health.Status}}' $service).Trim()
            if ($healthStatus -ne 'healthy') { throw "TURN profile: peerdrop health status is '$healthStatus', expected 'healthy'." }
            $coturn = & docker @turnProfile ps -q coturn
            if ($LASTEXITCODE -ne 0 -or !$coturn) { throw 'TURN profile: coturn container is missing.' }
            $coturnState = (& docker inspect --format '{{.State.Status}}' $coturn).Trim()
            if ($coturnState -ne 'running') { throw "TURN profile: coturn state is '$coturnState', expected 'running'." }
            $coturnLog = (& docker logs $coturn 2>&1) -join "`n"
            if ($coturnLog -match 'Cannot create pid file|Permission denied|Read-only file system') {
                throw 'TURN profile: coturn reported a filesystem write failure under read_only.'
            }

            $secret = $turnVars.PEERDROP_TURN_SECRET
            function Invoke-TurnProbe([string[]]$ProbeArgs) {
                ((& docker exec $coturn timeout 8 turnutils_uclient -W $secret -u smoke -n 1 -c @ProbeArgs 2>&1) -join "`n")
            }
            $privatePeer = Invoke-TurnProbe @('-e','10.0.0.1','127.0.0.1')
            if ($privatePeer -notmatch 'Forbidden IP') { throw 'TURN profile: relay to private peer 10.0.0.1 was not refused.' }
            $mappedPeer = Invoke-TurnProbe @('-x','-e','::ffff:10.0.0.1','::1')
            # With a single IPv4 --external-ip coturn cannot hand out IPv6 relays, so this probe usually fails at
            # allocation; either way no data may reach the IPv4-mapped private peer, and the deny range must be set.
            if ($mappedPeer -match 'tot_send_msgs=[1-9]' -and $mappedPeer -notmatch 'Forbidden IP') {
                throw 'TURN profile: data was relayed to IPv4-mapped private peer ::ffff:10.0.0.1.'
            }
            $coturnCmd = (& docker inspect --format '{{json .Config.Cmd}}' $coturn) -join ''
            if ($coturnCmd -notmatch [regex]::Escape('--denied-peer-ip=::ffff:0.0.0.0-::ffff:255.255.255.255')) {
                throw 'TURN profile: IPv4-mapped deny range is missing from the coturn command.'
            }
            $publicPeer = Invoke-TurnProbe @('-e','203.0.113.50','127.0.0.1')
            if ($publicPeer -match 'Forbidden IP' -or $publicPeer -notmatch 'tot_send_msgs=[1-9]') {
                throw 'TURN profile: relay to public peer 203.0.113.50 did not succeed.'
            }
            Set-Content -LiteralPath (Join-Path $artifactRoot 'turn-probes.log') -Value @($privatePeer, $mappedPeer, $publicPeer)
        }
        finally {
            & docker @turnProfile logs --no-color | Set-Content -LiteralPath (Join-Path $artifactRoot 'turn-service.log')
            & docker @turnProfile down --volumes --remove-orphans --rmi local
            $turnDownExit = $LASTEXITCODE
            foreach ($k in $turnVars.Keys) { [Environment]::SetEnvironmentVariable($k, $prevTurnVars[$k]) }
            if ($turnDownExit -ne 0) { throw "Could not clean up Compose project $turnProject." }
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
