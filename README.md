# Midnight Market

![Midnight Market 1.9.0 with sample data](release-tools/announce/1.png)

Midnight Market tracks a portfolio on Windows, Mac and iPhone. See Individual and Roth IRA accounts together, manage a watchlist and track price changes through regular and extended hours. Optional Discord linking connects your watchlist to market news.

## What's new in 1.9.0

- **Insights** shows each position’s daily impact, estimated and received income, historical risk and the result of a hypothetical price move.
- **Holdings** adapts from a compact widget to a wide table with position values, 52-week ranges, daily charts and after-hours prices.
- **Charts** support custom comparisons and trade and payout markers. Fund holdings use the latest available closing net asset value. The hour and day views can use recorded totals if history is incomplete.

## Desktop

Download [Windows](https://github.com/MidnightMarketApp/stock-widget/releases/latest) or [Mac](https://github.com/MidnightMarketApp/stock-widget/releases/tag/mac-v1.9.0) and follow the instructions for your platform. Mac downloads are available for Apple silicon and Intel.

Installed desktop copies check for updates on startup and every ten minutes while running. Select **Check for Updates** in the widget menu to check sooner. Each desktop file is checked against the SHA-256 hash in `manifest.json` before installation. Updates keep your accounts and settings on your device.

## iPhone

See the [native iPhone app guide](ios/README.md). The app checks for updated screens at launch. Reopen it to load a downloaded update, or use the update check in Settings. The [Scriptable loader](mobile/Midnight%20Market%20%28loader%29.js) downloads the latest compatible script when it runs.

## Data and refresh intervals

Set the active session quote interval as low as two seconds. Providers can delay prices, and mutual funds typically publish a single daily value. Portfolio positions update through manual edits or imported Fidelity files. A fresh price does not sync trades from a brokerage account.
