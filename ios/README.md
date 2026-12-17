# Midnight Market for iPhone

A real iPhone app with home screen and lock screen widgets. No Scriptable needed.

## Link the phone chart

1. Update the [native Xcode project](https://github.com/MidnightMarketApp/stock-widget/releases/tag/iphone-app) with your existing app ID and team. For Scriptable, reopen the Midnight Market loader to download the update.
2. Enable encrypted portfolio sync on Windows or Mac. Open **Settings → Account & sync → Recovery key** there.
3. On the phone, sign in to the same licensed Discord account. Open **Settings → Chart sync**, enter your `MM-R-` recovery key once, then tap **Link chart history**. If you use both phone apps, link each separately. The phone saves a derived chart key and a verification value in Keychain.
4. Match the symbols and share counts for each account you want to sync. Check **Sync now**. A phone can contribute readings for matching positions. It cannot replace the computer's holdings. Open the app to refresh charts. Home screen widgets follow the phone's own refresh schedule.

To remove the saved chart credentials, choose **Unlink this iPhone** and confirm. Keep your recovery key private.

## License and updates

Use your licensed Discord account. Run `/mystocks` in Midnight Market, choose **Account & sync**, then **Get sign-in code**. Enter the five-minute code in the app and include your personal license key on your first activation. The app and widgets require internet access to check your license.

Updating the screens alone leaves the installed native widget unchanged. Install the [latest project](https://github.com/MidnightMarketApp/stock-widget/releases/tag/iphone-app) over your existing copy with the same app ID and team. Open the app to sign in before adding a widget. If an older installation keeps asking for new codes, install the current native build so the session can be stored in Keychain.

## Install it on your iPhone (free Apple ID)

You need a Mac with **Xcode** (free in the Mac App Store) and a USB cable for your iPhone.

1. **Unzip** the download and open `ios/MidnightMarket.xcodeproj` (double-click it). Xcode opens.
2. **Make the app ID yours.** Open `Config.xcconfig` in Xcode and change
   `com.nickwilder.midnightmarket` to anything unique, like `com.yourname.midnightmarket`.
3. **Sign in.** Xcode → Settings → Accounts → **+** → Apple ID.
4. **Pick your team.** Click the blue **MidnightMarket** project at the top left → for **both** targets
   (MidnightMarket and MidnightWidget) open **Signing & Capabilities** → Team → *Your Name (Personal Team)*.
5. **Plug in your iPhone**, unlock it, tap **Trust**. Pick your iPhone at the top of Xcode.
6. On the iPhone: **Settings → Privacy & Security → Developer Mode → On** (it restarts).
7. Press **▶ Run** in Xcode. The first time, on the iPhone go to
   **Settings → General → VPN & Device Management → your Apple ID → Trust**, then open the app.
8. Add your stocks: tap the sliders button (top right) → **Import from a file…** and pick your
   Fidelity positions CSV, or the old widget's `stock-widget-data.json` from iCloud Drive → Scriptable.
9. Add the widgets: long-press the home screen → **+** → **Midnight Market**. Lock screen widgets are under
   Customize on the lock screen.

**Free Apple IDs expire apps after 7 days.** When it stops opening, plug the iPhone in and press Run again.
Your holdings are kept.

## How it refreshes

- In the app: live, every 10 seconds while it's open.
- Widgets: iPhone decides, usually every 15 to 30 minutes. Opening the app refreshes them right away.
