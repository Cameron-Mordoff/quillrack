> [!IMPORTANT]
> This is an early pre-release for testing. Unsaved text is lost if the app or the computer crashes, so save often.

## Install

The builds are not signed yet, so both systems warn you the first time.

**Windows 11:** run the `-setup.exe` file. If SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**. If Smart App Control is on, it can block the app, and Windows offers no exception for a single app.

**macOS 15 or later, Apple Silicon and Intel:** unpack the `.zip` file, move Quillrack to Applications and open it. macOS refuses the first time. Then go to **System Settings > Privacy & Security** and choose **Open Anyway** near the bottom. The button is there for about an hour.

`SHA256SUMS.txt` has the checksums. To check a download, compare it with the output of `Get-FileHash <file>` on Windows or `shasum -a 256 <file>` on macOS.
