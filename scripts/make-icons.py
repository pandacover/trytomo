# Export Tomo's transparent, square fox artwork for the app, README and website.
# Run with python scripts/make-icons.py (Pillow with WebP support).
from pathlib import Path

from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1]
fox = Image.open(root / 'assets/logo-source.png').convert('RGBA')


def mark(size):
    return fox.resize((size, size), Image.Resampling.LANCZOS)


# Desktop icons keep the inset cream tile. iOS supplies its own mask.
def icon(size, *, touch=False):
    inset = 0 if touch else round(size * 0.1)
    side = size - 2 * inset
    canvas = Image.new('RGBA', (size, size))
    ImageDraw.Draw(canvas).rounded_rectangle(
        (inset, inset, size - inset - 1, size - inset - 1),
        radius=0 if touch else round(side * 0.225),
        fill='#faf4f2',
    )
    width = round(side * 0.8)
    offset = (size - width) // 2
    canvas.alpha_composite(mark(width), (offset, offset))
    return canvas.convert('RGB') if touch else canvas


mark(512).save(root / 'src/renderer/src/assets/logo.png', optimize=True)
mark(256).save(root / 'assets/logo.png', optimize=True)
icon(1024).save(root / 'build/icon.png', optimize=True)
icon(256).save(root / 'assets/icon-256.png', optimize=True)
icon(512).save(root / 'src/renderer/public/icon.png', optimize=True)

site = root / 'site/static'
mark(176).save(site / 'logo-176.webp', quality=94)
mark(32).save(site / 'favicon-32.png', optimize=True)
icon(180, touch=True).save(site / 'apple-touch-icon.png', optimize=True)
