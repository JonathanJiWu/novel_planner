"""Shrink the README images written by capture.mjs.

Wide images are limited to 1760 px (twice the width GitHub shows a README at),
and each image becomes a 255-colour palette (median cut with dithering) whose
only transparency is the area outside its rounded corners. That keeps the eight
images near 1.6 MB without banding.

Usage: python scripts/readme-screenshots/compress.py docs/images/*.png
"""

import sys
from pathlib import Path

from PIL import Image

MAX_WIDTH = {"hero-light.png": 1760, "hero-dark.png": 1760, "themes.png": 1760}
# Colour that half-transparent edge pixels are blended with: the page an image
# is shown on (the dark hero is shown in GitHub's dark theme), or a phone bezel.
EDGE = {"hero-dark.png": (13, 17, 23), "one-question.png": (11, 12, 11), "themes.png": (11, 12, 11)}
CLEAR = 255  # palette index kept for fully transparent pixels


def compress(path: Path) -> None:
    image = Image.open(path).convert("RGBA")
    limit = MAX_WIDTH.get(path.name)
    if limit and image.width > limit:
        image = image.resize((limit, round(image.height * limit / image.width)), Image.LANCZOS)
    alpha = image.getchannel("A")
    flat = Image.new("RGBA", image.size, EDGE.get(path.name, (255, 255, 255)) + (255,))
    flat.alpha_composite(image)
    palette = flat.convert("RGB").quantize(CLEAR, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)
    palette.paste(CLEAR, mask=alpha.point(lambda value: 255 if value < 128 else 0))
    palette.putpalette(palette.getpalette()[: CLEAR * 3] + [0, 0, 0])
    before = path.stat().st_size
    palette.save(path, optimize=True, transparency=CLEAR)
    print(f"{path.name}: {image.width}x{image.height}, {before // 1024} KB -> {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    for name in sys.argv[1:]:
        compress(Path(name))
