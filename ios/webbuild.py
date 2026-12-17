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
    "function period", "function sessionNow", "const recentBars", "async function fetchQuote", "widgetIPC.handle('quotes:fetch'",
    "const CHART_RANGES", "async function fetchChart", "widgetIPC.handle('chart:fetch'",
    "function parseCsv", "const num", "function parseFidelityPositions", "const isActivityCsv", "function parseFidelityActivity",
    "const rolledFrom", "function applyTrades", "widgetIPC.handle('import:activity'", "widgetIPC.handle('trades:clear'", "widgetIPC.handle('import:fidelity'",
    "function mergeInto", "function alpacaCreds", "widgetIPC.handle('alpaca:set'", "const alpacaBad", "function alpacaSym", "async function alpacaLatest", "async function fetchOvernight", "widgetIPC.handle('overnight:fetch'", "async function fetchOvernightBars", "widgetIPC.handle('overnight:bars'",
    "function ownTickers", "async function weeklyReturn", "const todayET", "async function nasdaq", "const mdY", "const zacksCache", "async function zacksGet", "const zNum", "async function zacksStats", "widgetIPC.handle('zacks:get'", "const infoCache",
    "async function stockInfo", "widgetIPC.handle('info:get'", "let earnCache", "widgetIPC.handle('earnings:get'",
    "let lastSync", "async function syncDiscord", "widgetIPC.handle('discord:link'", "widgetIPC.handle('discord:unlink'",
    "function publicData", "widgetIPC.handle('store:get'", "widgetIPC.handle('store:set'",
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

host = rd('ios/Web/host.template.js').replace('/*__CHARTS__*/',rd('mobile/chart-sync.js')).replace('/*__MAIN__*/', logic).replace('__VERSION__', version)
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

import base64, hashlib
license_start, host = host.split('/*__START_PHONE__*/')
script = '\n(function () {\n"use strict";\n' + license_start + '\nfunction startPhone(initialStore) {\n' + host + '\n' + renderer + '\n}\n})();\n'
digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
policy = f"default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'sha256-{digest}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src https://lxgplgqzbvxlfrvazgga.supabase.co/rest/v1/rpc/mm_portal"
html = html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <meta http-equiv="Content-Security-Policy" content="'+policy+'">')
html = html.replace('<html lang="en">', '<html lang="en" class="mm-locked">')
html = html.replace('<body>', '<body>'+'\n<main id="mmLicense">\n  <div>\n    <strong>Midnight Market</strong>\n    <h1>Verify your license</h1>\n    <p id="mmLicenseMessage" role="status">Checking your license…</p>\n    <form id="mmLicenseForm" hidden autocomplete="off">\n      <label>Discord sign-in code\n        <input id="mmLicenseCode" type="password" placeholder="MM-D-…" maxlength="45" required autocomplete="off">\n      </label>\n      <label>License key · first activation only\n        <input id="mmLicenseKey" type="password" placeholder="MM-L-…" maxlength="45" autocomplete="off">\n      </label>\n      <button type="submit">Continue</button>\n      <button type="button" id="mmLicenseRetry" hidden>Check again</button>\n    </form>\n  </div>\n</main>\n')
html = html.replace('</style>', '\nhtml.mm-locked body > :not(#mmLicense), #mmLicense [hidden], html:not(.mm-locked) #mmLicense { display:none!important }\n#mmLicense { position:fixed; inset:0; overflow:auto; color:#f4f4ff; background:radial-gradient(ellipse at top left,#292255,#090b19 62%); font:16px/1.45 system-ui; color-scheme:dark; }\n#mmLicense > div { max-width:410px; padding:max(58px,env(safe-area-inset-top)) 24px 50px; margin:auto }\n#mmLicense strong { color:#b3aafe; font-size:16px }\n#mmLicense h1 { margin:32px 0 10px; font-size:28px; letter-spacing:-.8px }\n#mmLicense p { color:#c2c6da; margin:0 0 28px }\n#mmLicense label { font:500 14px system-ui; display:block; margin-bottom:20px }\n#mmLicense input, #mmLicense button { display:block; font:16px system-ui; color:white; background:#15182b; width:100%; box-sizing:border-box; padding:14px; border-radius:12px; border:1px solid #424966; margin-top:8px; -webkit-user-select:text; user-select:text }\n#mmLicense button { background:#6453dc; border:0; font-weight:600 }\n#mmLicense #mmLicenseRetry { background:transparent; color:#b7b1ff }\n'+'</style>')
assert '<html lang="en" class="mm-locked">' in html and '<main id="mmLicense">' in html and policy in html
html = html.replace('<script src="renderer.js"></script>', '<script>' + script + '</script>')


out = os.path.join(ROOT, 'ios', 'Web')
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)
open(os.path.join(out, 'version.txt'), 'w').write(str(number) + '\n')
print('ios web build v%s: %d bytes' % (version, len(html)))
