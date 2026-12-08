# Midnight Market

A live stock portfolio widget for the Windows desktop and iPhone, with a clean all-black look.

This repository is Midnight Market's update channel: installed copies check `manifest.json`
every 10 minutes and install any newer version. Every file is verified against the SHA-256
hash in the manifest before it is installed, and the app only accepts updates from this repository.

Holdings and settings are stored only on each device and are never part of an update.

## Download (Windows)

Get the latest zip from [Releases](https://github.com/XXgamerman46XX/stock-widget/releases/latest),
unzip it, and run `Midnight Market.exe`.

## iPhone

The `mobile/` folder is the iPhone version, which runs in the free
[Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app.
Copy `mobile/Midnight Market (loader).js` into a new Scriptable script; it downloads
`mobile/stock-widget.js` from here each time it runs, so it stays up to date automatically.
