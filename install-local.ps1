# Install a verified local release into an explicitly selected DSH profile.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ProfileName,
    [Parameter(Mandatory = $true)][string]$PackagePath,
    [Parameter(Mandatory = $true)][ValidatePattern('\A[0-9a-fA-F]{64}\z')][string]$Sha256,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $PackagePath
if ($file -isnot [System.IO.FileInfo] -or $file.Extension -ne '.tgz') {
    throw 'Choose a local release .tgz file.'
}
if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $Sha256) {
    throw 'Release checksum mismatch; not installed.'
}
$cli = (Get-Command dsh -CommandType Application | Select-Object -First 1).Source
$networkFlag = if ($Offline) { '--offline' } else { '--prefer-offline' }
if (-not $Offline) {
    Write-Host 'Using the local release archive. DSH may contact configured registries to validate profile dependencies.'
}
& $cli plugin --profile $ProfileName add $networkFlag --ignore-scripts $file.FullName
if ($LASTEXITCODE -ne 0) {
    throw 'DSH package installation failed. Check the error above. If offline metadata is missing, retry without -Offline only if registry access is allowed. Do not disable supply-chain checks.'
}
& $cli plugin --profile $ProfileName list dsh-standalone-memory --depth 0
if ($LASTEXITCODE -ne 0) { throw 'Unable to verify the package listing.' }
Write-Host 'Check the listed version against your release. This script does not restart DSH.'
