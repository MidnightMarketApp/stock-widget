MIDNIGHT MARKET - live portfolio widget for Windows
=============================================================

START IT
  1. Unzip this folder somewhere permanent (e.g. Documents\Midnight Market).
  2. Double-click "Midnight Market.exe".
     Windows may show "Windows protected your PC" because the app isn't
     code-signed: click "More info" -> "Run anyway". (Only the first time.)
  3. After activation, the widget appears at the top-right of your screen, plus a small
     green chart icon in the system tray (bottom-right, near the clock).

ACTIVATE YOUR LICENSE
  Connect to the internet. Enter your personal MM-L- key and select Activate
  with Discord. If you already activated, select Sign in with Discord.
  To use a private code, run /mystocks in the Midnight Market Discord server
  and select Account & sync, then Get sign-in code. Use the code within five
  minutes. Include the license key the first time.
  Close Account & sync to use the widget without enabling backups.

ADD YOUR STOCKS
  Right-click the widget and select Edit Holdings. Use the Individual / Roth IRA
  tabs at the top to pick which account you're editing. For each stock enter:
    Ticker  - e.g. AAPL, VOO, BRK-B
    Shares  - how many you own (fractions OK)
    Avg cost / share - what you paid on average. Needed for "All time" gain.
  Press Done. To change them later: right-click the widget -> Edit Holdings.

IMPORT FROM FIDELITY (no login needed)
  1. On Fidelity.com go to Accounts -> Positions -> click the Download icon (CSV).
  2. In the widget: right-click -> Edit Holdings -> "Import from Fidelity CSV".
  3. Pick the downloaded file. Tickers, shares and average cost fill in
     automatically and are sorted into the Individual or Roth IRA tab using
     the file's Account Name ("Roth" -> Roth IRA, otherwise Individual).
     Only the account(s) in the file are replaced - if you import a Roth-only
     file, your Individual holdings stay exactly as they were. Cash/money-
     market lines are skipped. Review, press Done.
  The big number at the top and the Today / All Time / After Hours boxes are
  BOTH accounts combined. Each tab's list shows that account's own stocks,
  value and day change.
  After you buy more, download a fresh CSV and import again.

USING IT
  - Switch accounts with the Individual / Roth IRA tabs at the bottom.
  - Drag anywhere on the widget to move it.
  - RESIZE: drag any edge or corner. A size readout (e.g. 412 x 380) shows
    while you drag. Hold Shift to snap to 10 px. For pixel-exact sizing,
    click the widget and press Ctrl + arrow keys (1 px) or Ctrl + Shift +
    arrows (10 px). Narrow/short sizes switch to a compact summary view.
    Position and size are remembered.
  - Pre-market (4-9:30 AM ET) and after-hours (4-8 PM ET) prices show in
    purple under each stock, with an AFTER HOURS / PRE-MARKET total at top.
  - Bottom-right shows "Live - Updated 3s ago". If it turns red, prices
    have stopped updating (check your internet connection).
  - Click a colored change badge (or the label bottom-left) to cycle:
      Today %  ->  Today $  ->  All-time $  ->  All-time %
  - Hover a row for full details on that position.
  - Right-click (or the ... button) for: Account, Size Preset,
    OLED Black Theme, Keep on Top, Lock Position & Size, Start with Windows,
    Refresh Now, Hide, Quit.
  - Left-click the tray icon to show/hide the widget.

NEW IN v4
  - Tap any stock for its page: chart (1D, 5D, 1M, 6M, 1Y, 5Y; hover or
    drag across it to read prices), your average cost shown as a yellow
    line, day and 52-week ranges, volume, and your position in each account.
  - Price alerts: on a stock's page, add "rises above", "falls below" or
    "moves +/- X% in a day". You get a Windows notification when it hits.
    Stocks with an alert show a bell. Manage all alerts in Edit Holdings.
  - Watchlist tab: stocks you're watching but don't own (not counted in
    your totals). Star a stock on its page to add it.
  - Allocation view (pie button above the list): how much of the account
    each stock is.
  - History view (chart button above the list): your portfolio value over
    time. Recorded daily from now on; earlier values are estimated from
    your current shares.
  - Settings -> "Show how much I hold in each stock": shows each holding's
    dollar value, share count and % of the account under its name.
  - Auto-import: download your positions from Fidelity.com and the widget
    picks the file up from Downloads automatically (turn off in Edit
    Holdings).

OVERNIGHT PRICES (optional)
  Stocks also trade overnight (Sun 8 PM - Fri 4 AM ET) on Blue Ocean ATS,
  the same overnight market Robinhood uses. To see those prices:
  1. Make a free account at alpaca.markets (no deposit needed) and go to
     API Keys -> Generate. Paper-trading keys work fine.
  2. Edit Holdings -> "Overnight prices (Alpaca)": paste the Key ID and
     Secret Key, press Save & Test.
  Overnight prices then show in purple and refresh at your chosen speed.
  Click the moon button above the list to see what each stock (and your
  shares in it) is up or down overnight compared with the 4 PM close.
  This view always combines Individual + Roth IRA into one list.
  Keys are stored encrypted on your PC only. Never share them.

DATA
  Prices come from Yahoo Finance (free, no account). During pre-market,
  regular hours and after hours the widget updates every 5 seconds
  (adjustable 2-60 sec in Edit Holdings); overnight and weekends it checks
  every 15 seconds.
  "Today" = shares x (current price - yesterday's close).
  "All time" = shares x (current price - your average cost).
  "After hours" = shares x (after-hours price - today's closing price).
  Your holdings are stored only on this PC in:
  %APPDATA%\stock-widget\widget-data.json

UPDATES
  The widget updates itself. Every 10 minutes it checks for a new version
  and installs it automatically (you'll see "Updated to vX" briefly).
  Right-click -> "Check for Updates" to check right away. Your holdings and
  settings are never touched by updates.
