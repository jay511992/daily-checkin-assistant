$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

try {
    $projectRoot = Split-Path -Parent $PSScriptRoot
    $manifest = Get-Content -LiteralPath (Join-Path $projectRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne $package.version) { throw 'manifest.json and package.json versions must match.' }

    $dist = Join-Path $projectRoot 'dist'
    $staging = Join-Path $dist ('package-' + [Guid]::NewGuid().ToString('N'))
    $extension = Join-Path $staging 'extension'
    [void](New-Item -ItemType Directory -Path $extension -Force)

    $runtimeFiles = @(Get-ChildItem -LiteralPath $projectRoot -File | Where-Object {
        $_.Extension -in @('.js', '.css', '.html') -or $_.Name -eq 'manifest.json'
    })
    foreach ($file in $runtimeFiles) {
        Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $extension $file.Name)
    }
    $icons = Join-Path $extension 'icons'
    [void](New-Item -ItemType Directory -Path $icons)
    foreach ($icon in @($manifest.icons.PSObject.Properties.Value) + @($manifest.action.default_icon.PSObject.Properties.Value) | Select-Object -Unique) {
        Copy-Item -LiteralPath (Join-Path $projectRoot $icon) -Destination (Join-Path $extension $icon)
    }

    $referencedFiles = @($manifest.background.service_worker, $manifest.action.default_popup) +
        @($manifest.icons.PSObject.Properties.Value) + @($manifest.action.default_icon.PSObject.Properties.Value)
    foreach ($script in $manifest.content_scripts) { $referencedFiles += @($script.js) }
    foreach ($file in $referencedFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $extension $file) -PathType Leaf)) {
            throw "Missing manifest resource: $file"
        }
    }

    $archive = Join-Path $dist ('daily-checkin-assistant-edge-' + $manifest.version + '.zip')
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $temporaryArchive = Join-Path $staging 'extension.zip'
    [System.IO.Compression.ZipFile]::CreateFromDirectory($extension, $temporaryArchive)
    Move-Item -LiteralPath $temporaryArchive -Destination $archive -Force
    Write-Output ('Version: ' + $manifest.version)
    Write-Output ('Unpacked: ' + $extension)
    Write-Output ('ZIP: ' + $archive)
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
