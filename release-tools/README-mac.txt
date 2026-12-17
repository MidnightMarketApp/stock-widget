MIDNIGHT MARKET - live portfolio widget for Mac
=============================================================

WHICH DOWNLOAD?
  Apple menu -> About This Mac. If the Chip says Apple M1/M2/M3/M4 (or newer),
  use the Apple-Silicon zip. If it says Intel, use the Intel zip.

INSTALL
  1. Double-click the zip to unzip it, then drag "Midnight Market" into your
     Applications folder.
  2. Open Terminal (Applications -> Utilities -> Terminal), paste this line and
     press Return. It tells macOS the app is OK to open, because it isn't from
     the App Store:

       xattr -cr "/Applications/Midnight Market.app"

  3. Open Midnight Market from Applications (or Spotlight: Cmd + Space, type
     Midnight Market). After activation, the widget appears at the top-right of your screen and
     a small chart icon appears in the menu bar at the top.

  If macOS still says the app "is damaged" or "can't be opened", run this in
  Terminal too, then open it again:

       codesign --force --deep -s - "/Applications/Midnight Market.app"

ACTIVATE YOUR LICENSE
  Connect to the internet. Enter your personal MM-L- key and select Activate
  with Discord. If you already activated, select Sign in with Discord.
  To use a private code, run /mystocks in the Midnight Market Discord server
  and select Account & sync, then Get sign-in code. Use the code within five
  minutes. Include the license key the first time.
  Close Account & sync to use the widget without enabling backups.

USING IT
  - Right-click the widget (or click the menu bar icon) for Edit Holdings,
    settings, Hide and Quit.
  - Drag the widget to move it, drag an edge or corner to resize it.
  - Import from Fidelity: download your Positions CSV on Fidelity.com, then
    Edit Holdings -> Import from Fidelity CSV. If macOS asks to let Midnight
    Market access your Downloads folder, choose Allow so auto-import works.
  - Settings -> Open at login starts it when you log in.

UPDATES
  The app updates itself in the background. New versions show up within
  about 10 minutes, no reinstall needed.
