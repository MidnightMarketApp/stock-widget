# Midnight Market

![Midnight Market 1.11.0 with sample data](release-tools/announce/1.png)

Midnight Market tracks a portfolio on Windows, Mac and iPhone. See Individual and Roth IRA accounts together, manage a watchlist and track price changes through regular and extended hours. Optional Discord linking connects your watchlist to market news.

## What's new in 1.11.0

- **Balance** follows the latest available prices across both accounts, including pre-market, after-hours and connected overnight quotes. Last close values the tracked shares at the last regular closing prices. Cash outside the widget is excluded. Overnight quotes are indicative bid/ask midpoints.
- **Charts** switch between Individual, Roth IRA and Combined independently of the holdings list. Each view has its own recorded values, trade adjustments and activity markers.
- **Insights → Risk** displays the arithmetic average of positive stock P/E ratios, weighted by position value across both accounts. Expand the card to see exclusions. Funds and stocks with missing or nonpositive earnings are left out. Coverage is relative to priced USD holdings.
- **Portfolio name** is local to the device. Select the title or go to Settings → Appearance to edit it and restore the default.

- **Overnight** ranks positions by their dollar impact on your portfolio, with separate rows for unavailable quotes.

## Desktop

Download [Windows](https://github.com/MidnightMarketApp/stock-widget/releases/latest) or [Mac](https://github.com/MidnightMarketApp/stock-widget/releases) and follow the instructions for your platform. Mac downloads are available for Apple silicon and Intel.

Installed desktop copies check for updates on startup and every ten minutes while running. Select **Check for Updates** in the widget menu to check sooner. Each desktop file is checked against the SHA-256 hash in `manifest.json` before installation. Updates keep your accounts and settings on your device.

## iPhone

See the [native iPhone app guide](ios/README.md). The app checks for updated screens at launch. Reopen it to load a downloaded update, or use the update check in Settings. The [Scriptable loader](mobile/Midnight%20Market%20%28loader%29.js) downloads the latest compatible script when it runs.

## Data and refresh intervals

Set the active session quote interval as low as two seconds. Providers can delay prices, and mutual funds typically publish a single daily value. Portfolio positions update through manual edits or imported Fidelity files. A fresh price does not sync trades from a brokerage account.
