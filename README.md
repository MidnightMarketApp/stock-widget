# Stock Widget

Apple-style live stock portfolio widget for the Windows desktop.

This repository is the widget's **update channel**: installed widgets check
`manifest.json` every 10 minutes and install any newer version. Every file is
verified against the SHA-256 hash in the manifest before it is installed, and
the widget only accepts updates from this repository.

Holdings and settings are stored only on each computer
(`%APPDATA%\stock-widget\widget-data.json`) and are never part of an update.

## iPhone

The `mobile/` folder is the iPhone version, which runs in the free
[Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app.
Copy `mobile/Stock Widget (loader).js` into a new Scriptable script; it
downloads `mobile/stock-widget.js` from here each time it runs, so it stays
up to date automatically.
