# Midnight Market

![Midnight Market 1.13.0 with sample data](release-tools/announce/1.png)

Midnight Market tracks a portfolio on Windows, Mac and iPhone. See Individual and Roth IRA accounts together, manage a watchlist and track price changes through regular and extended hours. Optional Discord linking connects your watchlist to market news.

## Activate your license

An active license and an internet connection are required. Ask the Midnight Market server owner for a license tied to your Discord account.

1. In Midnight Market on Discord, run `/mystocks` and choose **Account & sync**. If you need your issued key before activation, choose **Show my key**.
2. On Windows or Mac, enter the `MM-L-` key and select **Activate with Discord**. For later sign-ins, use **Sign in with Discord** with the same account. On iPhone, or if you prefer a code on desktop, select **Get sign-in code** in Discord and enter the five-minute `MM-D-` code. Include your license key on the first activation.
3. On desktop, close **Account & sync** to keep your portfolio local, or set up encrypted backup. A recovery key protects your backup. Keep it even if you enable optional Discord unlock.

Signing out locks the widget and keeps your portfolio on the device. If your connection drops, reconnect to verify the license. For the native iPhone widget, install the current [Xcode project](https://github.com/MidnightMarketApp/stock-widget/releases/tag/iphone-app) to update the extension as well.

## Desktop

Download [Windows](https://github.com/MidnightMarketApp/stock-widget/releases/latest) or [Mac](https://github.com/MidnightMarketApp/stock-widget/releases) and follow the instructions for your platform. Mac downloads are available for Apple silicon and Intel.

Installed desktop copies check for updates on startup and every ten minutes while running. Select **Check for Updates** in the widget menu to check sooner. Each desktop file is checked against the SHA-256 hash in `manifest.json` before installation. Updates keep your accounts and settings on your device.

## iPhone

See the [native iPhone app guide](ios/README.md). The app checks for updated screens at launch. Reopen it to load a downloaded update, or use the update check in Settings. The [Scriptable loader](mobile/Midnight%20Market%20%28loader%29.js) downloads the latest compatible script when it runs.

## Data and refresh intervals

Set the active session quote interval as low as two seconds. Providers can delay prices, and mutual funds typically publish a single daily value. Portfolio positions update through manual edits or imported Fidelity files. A fresh price does not sync trades from a brokerage account.
