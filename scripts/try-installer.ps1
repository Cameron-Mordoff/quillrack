# Installs Quillrack from its installer, starts it, closes it and removes it again.
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This installs and removes Quillrack on the computer it runs on, so it is only for CI.' }

$setup = Get-Item src-tauri/target/release/bundle/nsis/*-setup.exe
$folder = Join-Path $env:LOCALAPPDATA 'Quillrack'
Start-Process $setup -ArgumentList '/S' -Wait
$app = Start-Process (Join-Path $folder 'quillrack.exe') -PassThru

function Wait-Until([scriptblock]$Condition, [string]$What) {
  $deadline = (Get-Date).AddSeconds(30)
  while (-not (& $Condition)) {
    if ((Get-Date) -gt $deadline) { throw "Waited 30 seconds for $What" }
    Start-Sleep -Milliseconds 200
  }
  "OK: $What"
}

# The page sets this title, so the interface has loaded and can talk to Rust.
Wait-Until { $app.Refresh(); $app.MainWindowTitle -eq 'Untitled - Quillrack' } 'the window to show an empty file'
[void]$app.CloseMainWindow()
Wait-Until { $app.HasExited } 'the app to close without a question'

Start-Process (Join-Path $folder 'uninstall.exe') -ArgumentList '/S'
Wait-Until { -not (Test-Path (Join-Path $folder 'quillrack.exe')) } 'the uninstaller to remove the app'
