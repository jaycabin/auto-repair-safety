#!/usr/bin/env python3
"""Generate the AutoRepairGuard / 安修卫士 branding assets.

Outputs (all committed to build/):
  - icon.png              256x256 RGBA app / README icon
  - icon.ico              multi-size Windows icon (16..256)
  - installerSidebar.bmp  164x314 NSIS assisted-installer sidebar

Design: dark navy tile + amber shield + dark hard-hat silhouette.
Pure Pillow; no network or external assets beyond a CJK font for the sidebar.

Usage:
  /data/dsh/home/.cache/ar-tools/python/bin/python3 build/generate-icons.py
  python3 build/generate-icons.py --font /path/to/cjk-font.ttf

The font is only used for the installer sidebar text. If no CJK font is found,
the sidebar falls back to English-only text.
"""
from __future__ import annotations

import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT_PNG = os.path.join(ROOT, "icon.png")
OUT_ICO = os.path.join(ROOT, "icon.ico")
OUT_SIDEBAR = os.path.join(ROOT, "installerSidebar.bmp")

# Palette: deep navy background, amber brand accent.
NAVY_TOP = (9, 15, 26)
NAVY_BOTTOM = (21, 33, 52)
AMBER_LIGHT = (253, 224, 71)
AMBER = (245, 158, 11)
AMBER_DEEP = (217, 119, 6)
INK = (8, 14, 24)

S = 2048  # master render size (supersampled; final icon is 256)
FONT_CANDIDATES = [
    os.path.join(ROOT, "..", ".tools", "fonts", "wenkai.ttf"),
    "/data/dsh/home/.cache/render/fonts/wenkai.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]


def vertical_gradient(size: tuple[int, int], top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    width, height = size
    column = Image.new("RGB", (1, height))
    pixels = column.load()
    for y in range(height):
        t = y / max(1, height - 1)
        # ease the gradient slightly so the top stays darker
        t = t * t * (3 - 2 * t)
        pixels[0, y] = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
    return column.resize((width, height), Image.Resampling.BICUBIC)


def cubic(p0, p1, p2, p3, steps: int = 64):
    points = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        points.append((x, y))
    return points


def shield_points(scale: float = 1.0, cx: float = 0.5, cy: float = 0.5):
    """Classic shield silhouette in normalized 0..1 coordinates, then scaled."""
    # drawn in a 0..1 box: top edge arches slightly, sides taper to a bottom tip
    raw = [(0.205, 0.275), (0.5, 0.205), (0.795, 0.275)]
    raw += cubic((0.795, 0.275), (0.845, 0.490), (0.775, 0.700), (0.5, 0.845))
    raw += cubic((0.5, 0.845), (0.225, 0.700), (0.155, 0.490), (0.205, 0.275))

    def tx(p):
        return ((p[0] - 0.5) * scale + cx, (p[1] - 0.5) * scale + cy)

    return [tx(p) for p in raw]


def px(points, size: int = S):
    return [(round(x * size), round(y * size)) for x, y in points]


def build_master() -> Image.Image:
    # Background: rounded-square dark gradient, transparent corners.
    bg = vertical_gradient((S, S), NAVY_TOP, NAVY_BOTTOM).convert("RGBA")
    radius = int(S * 0.225)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), mask)

    # Soft amber glow behind the shield.
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([int(S * 0.12), int(S * 0.10), int(S * 0.88), int(S * 0.90)], fill=(245, 158, 11, 60))
    glow = glow.filter(ImageFilter.GaussianBlur(int(S * 0.11)))
    canvas = Image.alpha_composite(canvas, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    # Thin amber frame around the tile.
    frame = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    inset = int(S * 0.040)
    fd.rounded_rectangle(
        [inset, inset, S - 1 - inset, S - 1 - inset],
        radius=int(S * 0.185),
        outline=(245, 158, 11, 225),
        width=int(S * 0.020),
    )
    canvas = Image.alpha_composite(canvas, frame)

    # Shield in an amber gradient.
    smask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(smask).polygon(px(shield_points(0.90)), fill=255)
    shield_grad = vertical_gradient((S, S), AMBER_LIGHT, AMBER_DEEP).convert("RGBA")
    # Slight left-to-right light falloff for depth.
    shade = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shade)
    sd.rectangle([0, 0, S, S], fill=(120, 53, 15, 0))
    canvas.paste(shield_grad, (0, 0), smask)

    # Inner dark keyline to separate the hat from the shield edge.
    keyline = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    kd = ImageDraw.Draw(keyline)
    kd.line(px(shield_points(0.80)), fill=(8, 14, 24, 70), width=int(S * 0.010), joint="curve")
    keyline.putalpha(Image.composite(keyline.getchannel("A"), Image.new("L", (S, S), 0), smask))
    canvas = Image.alpha_composite(canvas, keyline)

    # Hard-hat silhouette (dome + wide brim + raised centre ridge).
    hat = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hat)

    dome_cx, dome_cy = S * 0.500, S * 0.570
    dome_rx, dome_ry = S * 0.182, S * 0.205
    hd.pieslice(
        [dome_cx - dome_rx, dome_cy - dome_ry, dome_cx + dome_rx, dome_cy + dome_ry],
        180,
        360,
        fill=INK + (255,),
    )
    hd.rectangle([dome_cx - dome_rx, dome_cy - 2, dome_cx + dome_rx, dome_cy + S * 0.030], fill=INK + (255,))
    # Brim: pill shape; slightly wider than the dome.
    brim_x0, brim_x1 = S * 0.243, S * 0.757
    brim_y0, brim_y1 = S * 0.590, S * 0.652
    hd.rounded_rectangle([brim_x0, brim_y0, brim_x1, brim_y1], radius=int(S * 0.031), fill=INK + (255,))
    # A tiny notch on the brim underside keeps it readable as a helmet, not a mushroom.
    hd.rounded_rectangle(
        [S * 0.315, S * 0.658, S * 0.685, S * 0.676],
        radius=int(S * 0.009),
        fill=INK + (255,),
    )

    # Raised centre ridge, a slightly lighter navy so the hat reads at 32px.
    hd.rounded_rectangle(
        [S * 0.480, S * 0.365, S * 0.520, S * 0.588],
        radius=int(S * 0.020),
        fill=(23, 36, 58, 255),
    )
    # Subtle highlight on the left of the dome.
    highlight = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hld = ImageDraw.Draw(highlight)
    hld.arc(
        [dome_cx - dome_rx + S * 0.030, dome_cy - dome_ry + S * 0.022, dome_cx + dome_rx - S * 0.030, dome_cy + dome_ry - S * 0.022],
        200,
        255,
        fill=(253, 224, 71, 120),
        width=int(S * 0.011),
    )
    highlight.putalpha(Image.composite(highlight.getchannel("A"), Image.new("L", (S, S), 0), smask))
    hat = Image.alpha_composite(hat, highlight)

    # Keep the hat inside the shield.
    hat.putalpha(Image.composite(hat.getchannel("A"), Image.new("L", (S, S), 0), smask))
    canvas = Image.alpha_composite(canvas, hat)

    # Tiny specular streaks in the tile's top-left for a finished look.
    glint = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gld = ImageDraw.Draw(glint)
    gld.ellipse([int(S * -0.10), int(S * -0.22), int(S * 0.50), int(S * 0.20)], fill=(255, 255, 255, 16))
    glint = glint.filter(ImageFilter.GaussianBlur(int(S * 0.04)))
    glint.putalpha(Image.composite(glint.getchannel("A"), Image.new("L", (S, S), 0), mask))
    canvas = Image.alpha_composite(canvas, glint)

    return canvas


def find_font(explicit: str | None) -> str | None:
    candidates = [explicit] if explicit else []
    candidates += FONT_CANDIDATES
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def fit_font(path: str | None, size: int, text: str):
    if path:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            pass
    return ImageFont.load_default()


def build_sidebar(font_path: str | None) -> Image.Image:
    W, H = 164, 314
    scale = 4  # render large, downsample for crisp text
    w, h = W * scale, H * scale
    bg = vertical_gradient((w, h), NAVY_TOP, NAVY_BOTTOM).convert("RGBA")

    # Amber glow from the lower right.
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([int(w * 0.10), int(h * 0.28), int(w * 1.25), int(h * 1.20)], fill=(245, 158, 11, 70))
    glow = glow.filter(ImageFilter.GaussianBlur(int(w * 0.22)))
    img = Image.alpha_composite(bg, glow)

    d = ImageDraw.Draw(img)
    # Left amber rail.
    d.rectangle([0, 0, 4 * scale, h], fill=AMBER + (255,))

    # Icon at the top.
    icon = build_master().resize((84 * scale, 84 * scale), Image.Resampling.LANCZOS)
    img.alpha_composite(icon, ((W - 84) // 2 * scale, 32 * scale))

    cjk = bool(font_path and os.path.basename(font_path) not in ("DejaVuSans-Bold.ttf", "DejaVuSans.ttf"))
    title = "安修卫士" if cjk else "AUTO REPAIR"
    subtitle = "汽修场地安全检测" if cjk else "GUARD"
    footer = "AUTO REPAIR GUARD"
    tagline = "离线 AI 检测 · 本地留证" if cjk else "OFFLINE AI SAFETY"

    title_font = fit_font(font_path, 26 * scale, title)
    sub_font = fit_font(font_path, 11 * scale, subtitle)
    foot_font = fit_font(font_path, 7 * scale, footer)
    tag_font = fit_font(font_path, 8 * scale, tagline)

    def centered(text: str, font, y: int, fill):
        bbox = d.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        d.text(((w - tw) / 2 - bbox[0], y - bbox[1]), text, font=font, fill=fill)

    centered(title, title_font, 128 * scale, (255, 255, 255, 255))
    # Amber rule under the title.
    d.rounded_rectangle(
        [int(w * 0.37), 164 * scale, int(w * 0.63), 167 * scale],
        radius=2 * scale,
        fill=AMBER + (255,),
    )
    centered(subtitle, sub_font, 178 * scale, (226, 232, 240, 255))
    centered(tagline, tag_font, 200 * scale, (148, 163, 184, 255))

    # Bottom: a fine amber line + wordmark.
    d.rectangle([int(w * 0.22), int(h - 44 * scale), int(w * 0.78), int(h - 44 * scale) + scale], fill=(245, 158, 11, 140))
    centered(footer, foot_font, 279 * scale, (148, 163, 184, 255))

    # Vignette-ish darkening at the top/bottom edges for depth.
    return img.convert("RGB").resize((W, H), Image.Resampling.LANCZOS)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--font", help="optional CJK TTF/TTC font path for the installer sidebar")
    args = parser.parse_args()

    master = build_master()

    png = master.resize((256, 256), Image.Resampling.LANCZOS)
    png.save(OUT_PNG, format="PNG", optimize=True)

    # Build every ICO size from the supersampled master. Pillow's ICO writer
    # re-samples the base image for each requested size, so feed it the
    # 256px master (the largest ICO frame; sizes above 256 are not valid).
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    ico_base = master.resize((256, 256), Image.Resampling.LANCZOS)
    ico_base.save(OUT_ICO, format="ICO", sizes=ico_sizes)

    font_path = find_font(args.font)
    if font_path:
        print(f"[icons] sidebar font: {font_path}")
    else:
        print("[icons] WARNING: no CJK font found; installer sidebar falls back to English text")
    sidebar = build_sidebar(font_path)
    sidebar.save(OUT_SIDEBAR, format="BMP")

    for path in (OUT_PNG, OUT_ICO, OUT_SIDEBAR):
        print(f"[icons] wrote {os.path.relpath(path, os.path.join(ROOT, '..'))} ({os.path.getsize(path)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
