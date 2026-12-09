# Midnight Market for iPhone

A real iPhone app with home screen and lock screen widgets. No Scriptable needed.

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
