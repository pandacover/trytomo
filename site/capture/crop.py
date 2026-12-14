# python site/capture/crop.py <shots outDir> site/static/shots: crops the captures (shots.mjs) and saves
# them as WebP for the site. Needs Pillow.
import os, sys
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)
k = 4  # crop boxes in a 720x450 preview of each 2880x1800 desktop capture
jobs = {
  'group': (None, 2400),
  'chat': (None, 2400),
  'browser': (None, 2400),
  'artifact': (None, 2400),
  'phone': (None, 780),
  'approval': ((244, 111, 604, 253), 1440),
  'teach': ((244, 214, 604, 356), 1440),
  'voice': ((240, 374, 608, 449), 1472),
  'bots': ((112, 43, 608, 417), 1984)
}
for theme in ('light', 'dark'):
  scene = 'forest-day' if theme == 'light' else 'forest-night'
  background = Image.open(os.path.join(os.path.dirname(__file__), '../../src/renderer/src/assets', scene + '.webp'))
  background.thumbnail((1440, 1440), Image.LANCZOS)
  background.save(os.path.join(dst, f'forest-{theme}.webp'), 'WEBP', quality=75, method=6)
  for name, (box, width) in jobs.items():
    im = Image.open(os.path.join(src, f'{name}-{theme}.png')).convert('RGB')
    if box: im = im.crop(tuple(round(v * k) for v in box))
    if im.width > width: im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    im.save(os.path.join(dst, f'{name}-{theme}.webp'), 'WEBP', quality=84, method=6)
    # Half size too, for phones and 1x screens (Shot.svelte's srcset).
    sm = im.resize((im.width // 2, round(im.height / 2)), Image.LANCZOS)
    sm.save(os.path.join(dst, f'{name}-{theme}-sm.webp'), 'WEBP', quality=84, method=6)
    print(name, theme, im.size, sm.size)
