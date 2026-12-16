"""Generate the demo label: a feature-rich, non-repeating image to wrap round a
can or bottle, plus an A4 print sheet with a scale check.

    python3 tools/demo-label/make_label.py [out_dir]

Writes (default out_dir = examples/cylinder-demo/assets):
    demo-label.png        print master, 200 x 90 mm at 300 dpi
    demo-label-target.png 1200 px wide copy to compile into a .mind
    demo-label-a4.pdf     A4 landscape sheet: label at 100 % + 100 mm scale bar

Needs Pillow and numpy. Deterministic (fixed seed).
"""
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W_MM, H_MM, DPI = 200.0, 90.0, 300
PX = lambda mm: int(round(mm / 25.4 * DPI))
W, H = PX(W_MM), PX(H_MM)
rng = random.Random(20261216)

PALETTE = [(18, 32, 47), (232, 93, 63), (244, 200, 66), (46, 134, 171), (247, 240, 228),
           (125, 60, 152), (39, 174, 96), (20, 20, 20), (255, 255, 255), (199, 0, 57)]


def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # very old Pillow
        return ImageFont.load_default()


def make():
    # Background: smooth colour field + fine grain, so no area is flat.
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    bg = np.zeros((H, W, 3), np.float32)
    for c in range(3):
        a, b, p = rng.uniform(0.002, 0.006), rng.uniform(0.003, 0.009), rng.uniform(0, 6.28)
        bg[..., c] = 150 + 60 * np.sin(xx * a + p) * np.cos(yy * b - p)
    bg += np.random.default_rng(7).normal(0, 10, bg.shape)
    img = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), 'RGB')
    d = ImageDraw.Draw(img)

    # Large shapes, then medium, then small: corners and blobs at every scale.
    for count, (rmin, rmax) in [(26, (120, 260)), (140, (40, 110)), (900, (6, 30))]:
        for _ in range(count):
            cx, cy = rng.uniform(0, W), rng.uniform(0, H)
            r = rng.uniform(rmin, rmax)
            col = rng.choice(PALETTE)
            kind = rng.random()
            if kind < 0.35:
                d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col, outline=rng.choice(PALETTE), width=max(1, int(r / 10)))
            elif kind < 0.75:
                n = rng.randint(3, 7)
                a0 = rng.uniform(0, 6.28)
                pts = [(cx + r * rng.uniform(0.5, 1.0) * math.cos(a0 + i * 2 * math.pi / n),
                        cy + r * rng.uniform(0.5, 1.0) * math.sin(a0 + i * 2 * math.pi / n)) for i in range(n)]
                d.polygon(pts, fill=col, outline=rng.choice(PALETTE))
            else:
                a = rng.uniform(0, 3.14)
                d.line([cx - r * math.cos(a), cy - r * math.sin(a), cx + r * math.cos(a), cy + r * math.sin(a)],
                       fill=col, width=max(2, int(r / 4)))

    # Text blocks spread round the label (text is excellent texture).
    words = ['CYLINDER', 'AR', 'WRAP', 'TRACK', 'LABEL', 'MINDAR', 'BOTTLE', 'CAN', 'CURVE', 'DEMO', 'PHI', 'AXIS']
    for i in range(36):
        s = rng.choice([40, 56, 72, 96, 130])
        txt = rng.choice(words) + (' %02d' % rng.randint(0, 99) if rng.random() < 0.5 else '')
        x, y = rng.uniform(-50, W - 100), rng.uniform(-20, H - 60)
        d.text((x + 3, y + 3), txt, font=font(s), fill=(0, 0, 0))
        d.text((x, y), txt, font=font(s), fill=rng.choice(PALETTE))

    # Front marker at the centre column (phase 0.5 = phi 0).
    cx, cy = W / 2, H / 2
    d.rectangle([cx - 230, cy - 120, cx + 230, cy + 120], fill=(247, 240, 228), outline=(18, 32, 47), width=10)
    d.text((cx, cy - 40), 'FRONT', font=font(110), fill=(18, 32, 47), anchor='mm')
    d.text((cx, cy + 62), 'mindar-cylinder demo', font=font(44), fill=(199, 0, 57), anchor='mm')
    d.polygon([(cx - 40, cy + 120), (cx + 40, cy + 120), (cx, cy + 170)], fill=(18, 32, 47))

    img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=60))
    return img


def a4_sheet(label):
    A4W, A4H = PX(297), PX(210)
    sheet = Image.new('RGB', (A4W, A4H), 'white')
    ox, oy = PX(48.5), PX(30)
    sheet.paste(label, (ox, oy))
    d = ImageDraw.Draw(sheet)
    # Crop marks.
    for x in (ox, ox + label.width):
        for y in (oy, oy + label.height):
            d.line([x - PX(8), y, x - PX(2), y], fill='black', width=3)
            d.line([x + PX(2), y, x + PX(8), y], fill='black', width=3)
            d.line([x, y - PX(8), x, y - PX(2)], fill='black', width=3)
            d.line([x, y + PX(2), x, y + PX(8)], fill='black', width=3)
    # 100 mm scale bar: print at 100 % ("actual size") and check it.
    sy = oy + label.height + PX(18)
    d.line([ox, sy, ox + PX(100), sy], fill='black', width=6)
    for i in range(11):
        x = ox + PX(10 * i)
        d.line([x, sy - PX(2 if i % 5 else 4), x, sy], fill='black', width=4)
    f = font(42)
    d.text((ox, sy + PX(3)), '100 mm - print at 100 % (actual size) and check this bar', font=f, fill='black')
    d.text((ox, sy + PX(11)), 'Label: 200 x 90 mm. Wrap it round a can or bottle with the FRONT box facing you;', font=f, fill='black')
    d.text((ox, sy + PX(17)), 'measure the circumference with a paper strip and enter it in the studio.', font=f, fill='black')
    return sheet


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', '..', 'examples', 'cylinder-demo', 'assets')
    os.makedirs(out, exist_ok=True)
    label = make()
    label.save(os.path.join(out, 'demo-label.png'), dpi=(DPI, DPI), optimize=True)
    t = label.resize((1200, round(1200 * H / W)), Image.LANCZOS)
    t.save(os.path.join(out, 'demo-label-target.png'), optimize=True)
    a4_sheet(label).save(os.path.join(out, 'demo-label-a4.pdf'), resolution=DPI)
    print('label', label.size, '-> target', t.size, '->', os.path.abspath(out))


if __name__ == '__main__':
    main()
