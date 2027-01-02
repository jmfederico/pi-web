#Requires -Version 7.4
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This smoke test requires Windows and Git for Windows' }

function Start-PiWebCommand($command) {
    $start = [Diagnostics.ProcessStartInfo]::new($env:ComSpec, "/d /c .\$command --shutdown-on-stdin")
    $start.WorkingDirectory = $prefix
    $start.RedirectStandardInput = $true
    # Leave the daemon endpoint unset so both commands derive the default named pipe.
    foreach ($key in @($start.Environment.Keys)) {
        if ($key -like 'PI_*') { [void]$start.Environment.Remove($key) }
    }
    $gitBin = Join-Path $env:ProgramFiles 'Git\bin'
    $start.Environment['PATH'] = "$gitBin;$prefix;$env:PATH"
    $start.Environment['SHELL'] = Join-Path $gitBin 'bash.exe'
    $start.Environment['HOME'] = $prefix
    $start.Environment['USERPROFILE'] = $prefix
    $start.Environment['PI_CODING_AGENT_DIR'] = Join-Path $prefix 'agent'
    $start.Environment['PI_WEB_DATA_DIR'] = Join-Path $prefix 'data'
    $start.Environment['PI_WEB_CONFIG'] = Join-Path $prefix 'config.json'
    $start.Environment['PI_WEB_HOST'] = '127.0.0.1'
    $start.Environment['PI_WEB_PORT'] = [string]$port
    $start.Environment['PI_WEB_OFFLINE'] = '1'
    $start.Environment['PI_OFFLINE'] = '1'
    $start.Environment['PI_WEB_SKIP_VERSION_CHECK'] = '1'
    [Diagnostics.Process]::Start($start)
}

function Stop-PiWebCommand($child) {
    try {
        if ($child.HasExited) { throw "Exited before shutdown with code $($child.ExitCode)" }
        $child.StandardInput.WriteLine()
        $child.StandardInput.Close()
        if (!$child.WaitForExit(15000)) { throw 'Timed out waiting for graceful shutdown' }
        if ($child.ExitCode -ne 0) { throw "Shutdown failed with code $($child.ExitCode)" }
    } finally {
        if (!$child.HasExited) {
            # The npm shim runs through cmd and Git sh. Kill only this launcher's tree.
            $child.Kill($true)
            [void]$child.WaitForExit(5000)
        }
        $child.Dispose()
    }
}

$prefix = [IO.Directory]::CreateTempSubdirectory('pi-web-').FullName
$daemon = $web = $null
$cleanupFailed = $false
try {
    npm.cmd pack --ignore-scripts --silent --pack-destination $prefix
    if ($LASTEXITCODE -ne 0) { throw 'npm pack failed' }
    $tarball = (Get-ChildItem -LiteralPath $prefix -Filter '*.tgz').FullName
    $piVersion = node -p "require('./package-lock.json').packages['node_modules/@earendil-works/pi-coding-agent'].version"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve the locked Pi SDK version' }
    npm.cmd install --global --prefix $prefix --allow-scripts=node-pty --no-audit --no-fund --fetch-retries=1 $tarball "@earendil-works/pi-coding-agent@$piVersion"
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
    $url = "http://127.0.0.1:$port"
    $daemon = Start-PiWebCommand 'pi-web-sessiond.cmd'
    $web = Start-PiWebCommand 'pi-web-server.cmd'
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    $request = @{ NoProxy = $true; ConnectionTimeoutSeconds = 5; OperationTimeoutSeconds = 5 }
    while ($true) {
        if ($daemon.HasExited -or $web.HasExited) { throw 'Windows runtime exited before readiness' }
        try {
            # The web process requests /runtime from sessiond for this response.
            $version = Invoke-RestMethod "$url/api/pi-web/version" @request
            if ($version.components.web.available -and $version.components.sessiond.available) { break }
            $reason = $version.components.sessiond.error
        } catch { $reason = $_.Exception.Message }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Windows runtime not ready: $reason" }
        Start-Sleep -Milliseconds 250
    }
    Invoke-WebRequest "$url/" @request | Out-Null
} finally {
    foreach ($child in $web, $daemon) {
        if ($null -eq $child) { continue }
        $command = $child.StartInfo.Arguments
        try { Stop-PiWebCommand $child } catch {
            Write-Warning "${command}: $_"
            $cleanupFailed = $true
        }
    }
    Remove-Item -LiteralPath $prefix -Recurse -Force
}
if ($cleanupFailed) { throw 'Windows runtime did not shut down cleanly' }
