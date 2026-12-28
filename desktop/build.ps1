param([Parameter(Mandatory=$true)][string]$SdkRoot, [Parameter(Mandatory=$true)][string]$WebViewBootstrapper, [Parameter(Mandatory=$true)][string]$NodeModules, [Parameter(Mandatory=$true)][string]$NodeLicense, [Parameter(Mandatory=$true)][string]$OutputRoot)
$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path $PSScriptRoot
$version = (Get-Content (Join-Path $sourceRoot 'package.json') -Raw | ConvertFrom-Json).version
$buildRoot = Join-Path $OutputRoot ('build-' + $version)
$payloadRoot = Join-Path $buildRoot 'payload'
$appRoot = Join-Path $payloadRoot 'app'
$desktopRoot = Join-Path $payloadRoot ('desktop\' + $version)
New-Item -ItemType Directory -Force $appRoot,$desktopRoot | Out-Null
foreach ($file in @('server.mjs','package.json','package-lock.json','.env.example','README.md')) {
    Copy-Item -LiteralPath (Join-Path $sourceRoot $file) -Destination $appRoot -Force
}
foreach ($directory in @('public','integrations')) { Copy-Item -LiteralPath (Join-Path $sourceRoot $directory) -Destination $appRoot -Recurse -Force }
if (-not (Test-Path (Join-Path $appRoot 'node_modules'))) { Copy-Item -LiteralPath $NodeModules -Destination $appRoot -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $appRoot 'runtime') | Out-Null
Copy-Item -LiteralPath (Get-Command node).Source -Destination (Join-Path $appRoot 'runtime\node.exe') -Force
Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $appRoot 'runtime\LICENSE') -Force
$sdkLib = Join-Path $SdkRoot 'lib\net462'
foreach ($dll in @('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')) { Copy-Item -LiteralPath (Join-Path $sdkLib $dll) -Destination $desktopRoot -Force }
Copy-Item -LiteralPath (Join-Path $SdkRoot 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $desktopRoot -Force
Copy-Item -LiteralPath $WebViewBootstrapper -Destination (Join-Path $desktopRoot 'MicrosoftEdgeWebview2Setup.exe') -Force
Get-ChildItem -LiteralPath $SdkRoot -Filter '*LICENSE*' -File | Copy-Item -Destination $desktopRoot -Force
Get-ChildItem -LiteralPath $SdkRoot -Filter 'NOTICE*' -File | Copy-Item -Destination $desktopRoot -Force
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$(Join-Path $sdkLib 'Microsoft.Web.WebView2.Core.dll')" "/reference:$(Join-Path $sdkLib 'Microsoft.Web.WebView2.WinForms.dll')" "/out:$(Join-Path $desktopRoot 'ShopFlow.exe')" (Join-Path $PSScriptRoot 'ShopFlow.cs')
if ($LASTEXITCODE -ne 0) { throw 'Desktop compilation failed' }
$payload = Join-Path $buildRoot 'payload.zip'
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Force }
Compress-Archive -Path (Join-Path $payloadRoot '*') -DestinationPath $payload -CompressionLevel Optimal
$exe = Join-Path $OutputRoot ('ShopFlow-Setup-' + $version + '.exe')
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:System.Windows.Forms.dll /reference:Microsoft.CSharp.dll "/resource:$payload,payload" "/out:$exe" (Join-Path $PSScriptRoot 'Setup.cs')
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed' }
Write-Output $exe
