param(
    [string] $OutputPath = "$PSScriptRoot\sorc-durable-move.exe"
)

$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    $csc = 'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path $csc)) {
    throw 'C# compiler (csc.exe) is required to build sorc-durable-move.exe.'
}

$source = Join-Path $PSScriptRoot 'sorc-durable-move.cs'
& $csc /nologo /optimize+ /target:exe /out:$OutputPath $source
if ($LASTEXITCODE -ne 0) {
    throw "csc failed with exit code $LASTEXITCODE"
}
Write-Output $OutputPath
