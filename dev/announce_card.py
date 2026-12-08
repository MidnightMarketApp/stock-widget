#!/usr/bin/env python3
"""Make the 1600x900 preview card shown in the Discord update announcement.
Usage: python3 dev/announce_card.py OUT.png "VERSION" "Title line 1|Title line 2" "Sub line 1|Sub line 2|Sub line 3" SCREENSHOT.png [CROP_HEIGHT]
Run from the repo (or project) root. The screenshot usually comes from dev/screenshot.py."""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

out, version, title, sub, shot = sys.argv[1:6]
crop_h = int(sys.argv[6]) if len(sys.argv) > 6 else None
F = '/usr/share/fonts/opentype/inter/'
f = lambda n, s: ImageFont.truetype(F + n, s)
W, H = 1600, 900
bg = Image.new('RGB', (W, H), (0, 0, 0))
g = Image.new('RGB', (W, H), (0, 0, 0)); d = ImageDraw.Draw(g)
d.ellipse((-300, -300, 900, 600), fill=(70, 35, 130)); d.ellipse((900, 400, 2000, 1300), fill=(10, 70, 30))
bg = Image.blend(bg, g.filter(ImageFilter.GaussianBlur(200)), 0.6).convert('RGBA'); d = ImageDraw.Draw(bg)
icon = Image.open('assets/bot-avatar.png').convert('RGBA').resize((72, 72))
m = Image.new('L', (72, 72), 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, 71, 71), 17, fill=255); bg.paste(icon, (90, 110), m)
d.text((180, 116), "Midnight Market", font=f('InterDisplay-Bold.otf', 36), fill=(255, 255, 255))
d.text((180, 156), f"NEW IN {version}", font=f('InterDisplay-Bold.otf', 22), fill=(191, 140, 255))
y = 260
for line in title.split('|'):
    d.text((90, y), line, font=f('InterDisplay-Bold.otf', 62), fill=(255, 255, 255)); y += 76
y += 18
for line in sub.split('|'):
    d.text((92, y), line, font=f('InterDisplay-Medium.otf', 30), fill=(185, 185, 195)); y += 42
s = Image.open(shot).convert('RGBA')
if crop_h: s = s.crop((0, 0, s.width, min(crop_h, s.height)))
mm = Image.new('L', s.size, 0); ImageDraw.Draw(mm).rounded_rectangle((0, 0, s.width - 1, s.height - 1), 56, fill=255); s.putalpha(mm)
hgt = 780; sw = int(s.width * hgt / s.height)
if sw > 720: sw = 720; hgt = int(s.height * sw / s.width)
s = s.resize((sw, hgt), Image.LANCZOS); x = W - 90 - sw; yy = (H - hgt) // 2
sh = Image.new('RGBA', (W, H), (0, 0, 0, 0)); ImageDraw.Draw(sh).rounded_rectangle((x - 4, yy + 12, x + sw + 4, yy + hgt + 18), 36, fill=(0, 0, 0, 190))
bg = Image.alpha_composite(bg, sh.filter(ImageFilter.GaussianBlur(20))); bg.alpha_composite(s, (x, yy))
bg.convert('RGB').save(out, quality=92)
print(out)
