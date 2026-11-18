[CmdletBinding()]
param(
    [ValidateSet('All','Unit','Integration','E2E','Harness','Compatibility')][string]$Layer = 'All',
    [ValidateRange(1024,65400)][int]$BasePort = 46100,
    [string[]]$TestFiles = @()
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $repoRoot
try {
    & node scripts/write-test-evidence.mjs capture
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & node scripts/prepare-browser-runner.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & docker build --tag peerdrop-tests:pw1.65.0-sdk10.0.115 .superpowers/runner-cache/docker
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $containerArgs = @('run','--rm','--init','--shm-size=1g',
        '--mount',"type=bind,source=$repoRoot,target=/workspace",
        '--mount','type=volume,target=/workspace/node_modules',
        '--mount','type=volume,target=/workspace/test-artifacts/profiles',
        '--env',"PEERDROP_TEST_BASE_PORT=$BasePort",'peerdrop-tests:pw1.65.0-sdk10.0.115',
        'bash','-c','cp /workspace/scripts/run-browser-container.sh /tmp/peerdrop-test-run.sh && exec bash /tmp/peerdrop-test-run.sh "$@"','peerdrop-test',$Layer) + $TestFiles
    & docker @containerArgs
    $result = $LASTEXITCODE
    if ($result -eq 0) {
        & node scripts/write-test-evidence.mjs verify
        $result = $LASTEXITCODE
        if ($result -eq 0 -and $Layer -eq 'All') {
            & node scripts/summarize-test-evidence.mjs
            $result = $LASTEXITCODE
        }
    }
}
finally { Pop-Location }
exit $result
