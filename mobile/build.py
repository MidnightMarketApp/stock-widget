#!/usr/bin/env python3
"""Build mobile/stock-widget.js (Scriptable module) from the desktop UI + mobile pieces.
Usage: build.py OUT_DIR VERSION"""
import json, re, sys, os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out_dir, version = sys.argv[1], int(sys.argv[2])
rd = lambda p: open(os.path.join(ROOT, p), encoding='utf-8').read()

html = rd('src/index.html')
css = rd('src/styles.css') + '\n' + rd('mobile/mobile.css')
shim = rd('mobile/shim.js').replace('/*__CHARTS__*/',rd('mobile/chart-sync.js'))
renderer = '\n'.join(rd('src/' + n + '.js') for n in ('metrics', 'insights', 'renderer'))
for n in ('metrics', 'insights'):
    html = html.replace(f'<script src="{n}.js"></script>', '')
for name, s in (('styles', css), ('shim', shim), ('renderer', renderer)):
    assert '</script' not in s.lower() and '</style' not in s.lower(), name

html = re.sub(r'\s*<meta http-equiv="Content-Security-Policy"[^>]*>', '', html)
html = html.replace('<meta charset="UTF-8">',
    '<meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">')
assert '<link rel="stylesheet" href="styles.css">' in html
html = html.replace('<link rel="stylesheet" href="styles.css">', '<style>\n' + css + '\n</style>')
assert '<script src="renderer.js"></script>' in html
html = html.replace('<script src="renderer.js"></script>',
    '<script>/*__INIT__*/\n' + shim + '\n</script>\n<script>\n' + renderer + '\n</script>')

core = rd('mobile/core.js')
core = core.replace('__VERSION__', str(version), 1).replace('__HTML__', json.dumps(html), 1)

os.makedirs(os.path.join(out_dir, 'mobile'), exist_ok=True)
open(os.path.join(out_dir, 'mobile', 'stock-widget.js'), 'w', encoding='utf-8').write(core)
shutil.copy(os.path.join(ROOT, 'mobile', 'loader.js'), os.path.join(out_dir, 'mobile', 'Midnight Market (loader).js'))
print('mobile build v%d: %d bytes' % (version, len(core)))
