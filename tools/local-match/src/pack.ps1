param([Parameter(Mandatory=$true)][string]$SourceZip)
$ErrorActionPreference='Stop'
$folder=Split-Path -Parent $PSScriptRoot
$kit=Join-Path $folder 'kit'
$zip=Join-Path $folder 'zjzr-fix131-local-kit.zip'
if(Test-Path -LiteralPath $zip){throw 'Existing output. Choose a clean build folder.'}
if((Get-FileHash -LiteralPath $SourceZip).Hash -ne '54bede8883c57110bec544e0937fd26cd8a55c03821a217946cef8711f6ac307'){throw 'Wrong public source'}
$service=Join-Path $kit 'service'
if(Test-Path -LiteralPath $service){throw 'Use a fresh staging directory without player data.'}
if(@(Get-ChildItem -Force -LiteralPath $kit).Count -ne 1 -or !(Test-Path -LiteralPath (Join-Path $kit 'LocalMatch.exe'))){throw 'Not a clean build'}
[void][IO.Directory]::CreateDirectory($service)
$reader=[IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $SourceZip).ProviderPath)
try {
    $items=@($reader.Entries|Where-Object {$_.FullName -cmatch '^(?:start-local\.js|server/tcp-server/(?:handlers/|data/)?[\w.-]+\.(?:js|json|csv))$'})
    if($items.Count -ne 86){throw 'Check source inventory'}
    foreach($entry in $items){
        $target=Join-Path $service $entry.FullName
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $target))
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target)
    }
} finally {$reader.Dispose()}
$guide=Join-Path $kit '使用说明.txt'
$utf8=[Text.UTF8Encoding]::new($true)
[IO.File]::WriteAllText($guide,[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Guide.txt')).Replace("`n","`r`n"),$utf8)
[IO.File]::WriteAllText((Join-Path $kit 'StartService.cmd'),[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'StartService.cmd')).Replace("`n","`r`n")+"`r`n",[Text.Encoding]::ASCII)
$files=@(Get-ChildItem -LiteralPath $kit -Recurse -Force -File)
if($files.Count -ne 89 -or @($files|Where-Object {$_.LinkType -or $_.Name -match '\.(apk|pfx|bin|db|sqlite|pem|key|zip)$'}).Count){throw 'Unexpected files'}
[IO.Compression.ZipFile]::CreateFromDirectory($kit,$zip,[System.IO.Compression.CompressionLevel]::Optimal,$false,[Text.Encoding]::UTF8)
Get-FileHash -LiteralPath $zip|Select-Object -ExpandProperty Hash