# Packs a built app as an unsigned MSIX package, for trying it out. See docs/decisions/0008-msix.md.
#   npm run tauri build -- --no-bundle
#   ./scripts/pack-msix.ps1
# With `-Exe quillrack-harness` it packs the test build.
#Requires -Version 7
param([string]$Exe = 'quillrack')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$release = Join-Path $root 'src-tauri/target/release'
$version = (Get-Content "$root/package.json" -Raw | ConvertFrom-Json).version
$suffix = $Exe -replace '^quillrack-?', ''

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/makeappx.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $makeappx) { throw 'makeappx.exe is missing. It comes with the Windows SDK.' }

$layout = Join-Path $release "msix/$Exe"
if (Test-Path $layout) { Remove-Item $layout -Recurse -Force }
$assets = New-Item "$layout/Assets" -ItemType Directory
Copy-Item "$release/$Exe.exe" $layout

$icons = New-Item (Join-Path ([IO.Path]::GetTempPath()) "quillrack-msix-$([guid]::NewGuid())") -ItemType Directory
try {
  node "$root/node_modules/@tauri-apps/cli/tauri.js" icon "$root/src-tauri/icons/icon.svg" -o $icons *> $null
  if ($LASTEXITCODE) { throw 'Making the icons failed.' }
  'StoreLogo', 'Square44x44Logo', 'Square150x150Logo' | ForEach-Object { Copy-Item "$icons/$_.png" $assets }
} finally {
  Remove-Item $icons -Recurse -Force
}

$values = @{
  name      = 'Quillrack.Trial' + ($suffix ? ".$suffix" : '')
  title     = 'Quillrack' + ($suffix ? " ($suffix)" : '')
  # Windows only accepts an unsigned package with this number in the publisher. The Store gives us the real one.
  publisher = 'CN=Quillrack Trial, OID.2.25.311729368913984317654407730594956997722=1'
  version   = $version
  exe       = $Exe
}
$manifest = Get-Content "$root/src-tauri/msix/AppxManifest.xml" -Raw
foreach ($key in $values.Keys) { $manifest = $manifest.Replace("{{$key}}", $values[$key]) }
Set-Content "$layout/AppxManifest.xml" $manifest -NoNewline

$package = "$layout.msix"
& $makeappx pack /o /h SHA256 /d $layout /p $package | Select-Object -Last 3
if ($LASTEXITCODE) { throw 'makeappx refused the package.' }
'{0}: {1:N1} MB' -f $package, ((Get-Item $package).Length / 1MB)
