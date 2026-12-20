param([Parameter(Mandatory=$true)][string]$LuaJit,[Parameter(Mandatory=$true)][string]$Source)
$ErrorActionPreference="Stop"
$LuaJit=(Resolve-Path -LiteralPath $LuaJit).ProviderPath
$Source=(Resolve-Path -LiteralPath $Source).ProviderPath
Set-Location -LiteralPath $PSScriptRoot
$base=Join-Path $Source 'client-patch\Application.lua'
$map=Join-Path $Source 'server\tcp-server\data\member_portraits.json'
if ((Get-FileHash -LiteralPath $base).Hash -ne '18ede5962cf384acfa1afdbcb4e9fd50b8b32fc2a645657ea2e5c85af1bf84c1' -or
    (Get-FileHash -LiteralPath $map).Hash -ne 'ab73e12eddd272c19183dd12dfc372a7a49d47cb02fc8477bc7864dee3928e90') {throw 'Source mismatch'}
Copy-Item -LiteralPath $base -Destination .\Application.lua
Copy-Item -LiteralPath $map -Destination .\portraits.json
& $LuaJit compile.lua
if ($LASTEXITCODE) {throw 'Lua compile failed'}
$out=Join-Path (Split-Path -Parent $PSScriptRoot) 'kit'
[void][IO.Directory]::CreateDirectory($out)
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /optimize+ /platform:anycpu /codepage:65001 "/out:$out\LocalMatch.exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.IO.Compression.dll /resource:entry.bin,entry /resource:scene.bin,scene /resource:profile.bin,profile /resource:portraits.json,portraits Build.cs Window.cs
if($LASTEXITCODE){throw 'C# compile failed'}
Get-FileHash -LiteralPath "$out\LocalMatch.exe" | Select-Object -ExpandProperty Hash
