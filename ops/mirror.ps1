param([switch]$Follow, [switch]$Setup, [string]$SshHost = $env:DSB_MIRROR_SSH_HOST)

$ErrorActionPreference = 'Stop'
# Local fallback for .env.mirror (ignored by Git). Never evaluate file contents.
$settings = Join-Path (Split-Path $PSScriptRoot -Parent) '.env.mirror'
if (!$SshHost -and (Test-Path -LiteralPath $settings)) {
    foreach ($line in Get-Content -LiteralPath $settings) {
        if ($line -match '^DSB_MIRROR_SSH_HOST=(.+)$') {
            $SshHost = $Matches[1].Trim()
            break
        }
    }
}
if (!$SshHost -or $SshHost -match '^-|\s') {
    throw 'Set DSB_MIRROR_SSH_HOST in your environment or .env.mirror, or pass -SshHost user@host.'
}
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    New-Item -ItemType Directory -Force data | Out-Null
    $lock = [IO.File]::Open("$PWD/data/mirror.lock", 'OpenOrCreate', 'ReadWrite', 'None')
    if ($Setup -or !(Test-Path data/mirror.exe)) {
        docker compose -f compose.mirror.yaml up -d --wait --build
        if ($LASTEXITCODE) { throw 'Mirror startup failed' }
        foreach ($topic in 'dsb.raw','dsb.netex.changes') {
            docker compose -f compose.mirror.yaml exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --create --if-not-exists --topic $topic --partitions 1 --replication-factor 1
            if ($LASTEXITCODE) { throw "Cannot prepare local $topic" }
        }
        docker build --target build -t dsbtrack-mirror-build ./ingest
        if ($LASTEXITCODE) { throw 'Go build environment failed' }
        docker run --rm --network none --mount "type=bind,source=$PWD/ingest,target=/src,readonly" `
            --mount "type=bind,source=$PWD/data,target=/out" -v dsbtrack-mirror-cache:/root/.cache/go-build `
            -e GOOS=windows -e GOARCH=amd64 dsbtrack-mirror-build go build -o /out/mirror.exe ./cmd/mirror
        if ($LASTEXITCODE) { throw 'Mirror build failed' }
    }
    $options = @('-host', $SshHost)
    if ($Follow) { $options += '-follow' }
    & .\data\mirror.exe @options
    if ($LASTEXITCODE) { throw 'Mirror sync failed' }
} finally {
    if ($lock) { $lock.Dispose() }
    Pop-Location
}
