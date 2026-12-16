#!/usr/bin/env python3
"""Build ios/Web/index.html: the desktop widget's own screens + the desktop app's own logic (copied from main.js)
running inside the iPhone app. Run from the project root: python3 ios/webbuild.py [VERSION]
Every release rebuilds this, so the iPhone app always matches the PC version."""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rd = lambda p: open(os.path.join(ROOT, p), encoding='utf-8').read()
version = sys.argv[1] if len(sys.argv) > 1 else '0'
# "62" for a release, "62.1", "62.2"... for phone-only screen updates between releases.
# version.txt holds build*100 + n so every update counts higher and the iPhone app downloads it by itself.
_b, _, _n = version.partition('.')
number = int(_b) * 100 + int(_n or 0)

main = rd('main.js').split('\n')

# top-level statements of main.js the phone needs, in order (each is copied verbatim)
STARTS = [
    "const UA", "const ACCOUNTS", "const DEFAULTS",
    "function period", "function sessionNow", "const recentBars", "async function fetchQuote", "ipcMain.handle('quotes:fetch'",
    "const CHART_RANGES", "async function fetchChart", "ipcMain.handle('chart:fetch'",
    "function parseCsv", "const num", "function parseFidelityPositions", "const isActivityCsv", "function parseFidelityActivity",
    "const rolledFrom", "function applyTrades", "ipcMain.handle('import:activity'", "ipcMain.handle('trades:clear'", "ipcMain.handle('import:fidelity'",
    "function mergeInto", "function alpacaCreds", "ipcMain.handle('alpaca:set'", "const alpacaBad", "function alpacaSym", "async function alpacaLatest", "async function fetchOvernight", "ipcMain.handle('overnight:fetch'", "async function fetchOvernightBars", "ipcMain.handle('overnight:bars'",
    "function ownTickers", "async function weeklyReturn", "const todayET", "async function nasdaq", "const mdY", "const zacksCache", "async function zacksGet", "const zNum", "async function zacksStats", "ipcMain.handle('zacks:get'", "const infoCache",
    "async function stockInfo", "ipcMain.handle('info:get'", "let earnCache", "ipcMain.handle('earnings:get'",
    "let lastSync", "async function syncDiscord", "ipcMain.handle('discord:link'", "ipcMain.handle('discord:unlink'",
    "function publicData", "ipcMain.handle('store:get'", "ipcMain.handle('store:set'",
]
END = re.compile(r'^(\}|\}\);|\};|\}\)\);)\s*$')

def statement(start):
    for i, line in enumerate(main):
        if line.startswith(start):
            opens = line.count('{') + line.count('(') + line.count('[')
            closes = line.count('}') + line.count(')') + line.count(']')
            if opens == closes:               # one-line statement
                return line
            for j in range(i + 1, len(main)):
                if END.match(main[j]):
                    return '\n'.join(main[i:j + 1])
            raise SystemExit('no end for ' + start)
    raise SystemExit('not found in main.js: ' + start)

logic = '\n\n'.join(statement(s) for s in STARTS)

host = rd('ios/Web/host.template.js').replace('/*__MAIN__*/', logic).replace('__VERSION__', version)
html = rd('src/index.html')
css = rd('src/styles.css') + '\n' + rd('mobile/mobile.css') + '\n' + rd('ios/Web/ios.css')
renderer = '\n'.join(rd('src/' + n + '.js') for n in ('metrics', 'insights', 'renderer'))
for n in ('metrics', 'insights'):
    html = html.replace(f'<script src="{n}.js"></script>', '')
for name, s in (('styles', css), ('host', host), ('renderer', renderer)):
    assert '</script' not in s.lower() and '</style' not in s.lower(), name

html = re.sub(r'\s*<meta http-equiv="Content-Security-Policy"[^>]*>', '', html)
html = html.replace('<meta charset="UTF-8">',
    '<meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">')
assert '<link rel="stylesheet" href="styles.css">' in html
html = html.replace('<link rel="stylesheet" href="styles.css">', '<style>\n' + css + '\n</style>')
assert '<script src="renderer.js"></script>' in html
html = html.replace('<script src="renderer.js"></script>', '<script>\n' + host + '\n</script>\n<script>\n' + renderer + '\n</script>')

out = os.path.join(ROOT, 'ios', 'Web')
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)
open(os.path.join(out, 'version.txt'), 'w').write(str(number) + '\n')
print('ios web build v%s: %d bytes' % (version, len(html)))
