# Midnight Market

![Midnight Market 1.12.0 with sample data](release-tools/announce/1.png)

Midnight Market tracks a portfolio on Windows, Mac and iPhone. See Individual and Roth IRA accounts together, manage a watchlist and track price changes through regular and extended hours. Optional Discord linking connects your watchlist to market news.

## What's new in 1.12.0

- **Appearance** has a live preview and five sections: Style (theme, accent color, up/down colors, text size, row spacing, night sky header), Top (Day open/close, the Today, Open P&L and after-hours cards, price flash), Tabs (hide Insights, Allocation, History or Overnight), Stocks (logos, names, mini charts and more) and Charts.
- **Day open / Day close** under your balance shows what both accounts were worth at the 9:30 AM open while the market is open, then switches to the 4 PM close.
- **iPhone widgets** are redesigned, with today's chart, a refresh button and options (account, which stocks, background, % or $). A new Stock widget follows any ticker. Reinstall the iPhone app once from Xcode to get them.

## Desktop

Download [Windows](https://github.com/MidnightMarketApp/stock-widget/releases/latest) or [Mac](https://github.com/MidnightMarketApp/stock-widget/releases) and follow the instructions for your platform. Mac downloads are available for Apple silicon and Intel.

Installed desktop copies check for updates on startup and every ten minutes while running. Select **Check for Updates** in the widget menu to check sooner. Each desktop file is checked against the SHA-256 hash in `manifest.json` before installation. Updates keep your accounts and settings on your device.

## iPhone

See the [native iPhone app guide](ios/README.md). The app checks for updated screens at launch. Reopen it to load a downloaded update, or use the update check in Settings. The [Scriptable loader](mobile/Midnight%20Market%20%28loader%29.js) downloads the latest compatible script when it runs.

## Data and refresh intervals

Set the active session quote interval as low as two seconds. Providers can delay prices, and mutual funds typically publish a single daily value. Portfolio positions update through manual edits or imported Fidelity files. A fresh price does not sync trades from a brokerage account.
