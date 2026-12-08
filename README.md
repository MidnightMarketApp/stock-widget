# Midnight Market

![Midnight Market](dev/social-preview.png)

A live stock portfolio widget for Windows, Mac and iPhone, with a clean all-black look: live prices,
after-hours and overnight prices, a Robinhood-style portfolio chart, 52-week ranges, price alerts,
and a Discord bot that posts news for the stocks you follow.

This repository is Midnight Market's update channel: installed copies check `manifest.json`
every 10 minutes and install any newer version. Every file is verified against the SHA-256
hash in the manifest before it is installed, and the app only accepts updates from this repository.

Holdings and settings are stored only on each device and are never part of an update.

## Download

Get the latest version from [Releases](https://github.com/MidnightMarketApp/stock-widget/releases):

- **Windows:** download the Windows zip, unzip it, and run `Midnight Market.exe`.
- **Mac:** download the Apple Silicon (M1 or newer) or Intel zip, drag Midnight Market into Applications,
  run `xattr -cr "/Applications/Midnight Market.app"` in Terminal, then open it.

## iPhone

The `mobile/` folder is the iPhone version, which runs in the free
[Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app.
Copy `mobile/Midnight Market (loader).js` into a new Scriptable script; it downloads
`mobile/stock-widget.js` from here each time it runs, so it stays up to date automatically.
