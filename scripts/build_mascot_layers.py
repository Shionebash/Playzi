"""Build aligned Live2D/Inochi2D backup layers, PSD export, and web rig assets
for the Playzi 2D mascot from the approved master + decomposition passes.

Usage:
    .venv\\Scripts\\python.exe scripts/build_mascot_layers.py
"""

from __future__ import annotations

import collections
import json
import os
import struct
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "compañera assets" / "mascot-rig"
PASS_DIR = SRC_DIR / "raw-passes"
BACKUP_LAYERS_DIR = SRC_DIR / "layers"
WEB_DIR = ROOT / "static" / "assets" / "mascot-rig"
WEB_LAYERS_DIR = WEB_DIR / "layers"

CANVAS = 1024
WEB_SIZE = 768

# Measured exact 1:1 facial anchor centers on master_neutral.jpg (1024x1024)
# Sprites in pass_face_parts.jpg are already 1:1 scale with master_neutral.jpg (no resizing!)
EYE_L_CENTER = (439, 347)
EYE_R_CENTER = (585, 347)
IRIS_L_CENTER = (451, 352)
IRIS_R_CENTER = (573, 352)
BROW_L_CENTER = (454, 297)
BROW_R_CENTER = (570, 297)
MOUTH_CENTER = (512, 435)


def remove_exterior_white(
    img: Image.Image,
    bg_thresh: int = 238,
    soft_thresh: int = 215,
    erode_fringe: bool = True,
) -> Image.Image:
    """Flood-fill exterior near-white background to alpha=0 while preserving
    interior white regions (tank top, eye sclera, highlights).
    """
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    def is_bg(r: int, g: int, b: int) -> bool:
        return r >= bg_thresh and g >= bg_thresh and b >= bg_thresh

    visited = bytearray(w * h)
    q: collections.deque[tuple[int, int]] = collections.deque()

    # Seed flood-fill from all 4 image borders
    for x in range(w):
        for y in (0, h - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))

    while q:
        cx, cy = q.popleft()
        px[cx, cy] = (0, 0, 0, 0)
        if cx > 0:
            idx = cy * w + (cx - 1)
            if not visited[idx]:
                r, g, b, _ = px[cx - 1, cy]
                if is_bg(r, g, b):
                    visited[idx] = 1
                    q.append((cx - 1, cy))
        if cx + 1 < w:
            idx = cy * w + (cx + 1)
            if not visited[idx]:
                r, g, b, _ = px[cx + 1, cy]
                if is_bg(r, g, b):
                    visited[idx] = 1
                    q.append((cx + 1, cy))
        if cy > 0:
            idx = (cy - 1) * w + cx
            if not visited[idx]:
                r, g, b, _ = px[cx, cy - 1]
                if is_bg(r, g, b):
                    visited[idx] = 1
                    q.append((cx, cy - 1))
        if cy + 1 < h:
            idx = (cy + 1) * w + cx
            if not visited[idx]:
                r, g, b, _ = px[cx, cy + 1]
                if is_bg(r, g, b):
                    visited[idx] = 1
                    q.append((cx, cy + 1))

    if erode_fringe:
        # Softly de-fringe 2px boundary adjacent to transparent background
        boundary = []
        for y in range(1, h - 1):
            row_off = y * w
            for x in range(1, w - 1):
                if visited[row_off + x]:
                    continue
                if (
                    visited[row_off + x - 1]
                    or visited[row_off + x + 1]
                    or visited[row_off - w + x]
                    or visited[row_off + w + x]
                ):
                    boundary.append((x, y))

        for x, y in boundary:
            r, g, b, a = px[x, y]
            lum = (r + g + b) // 3
            if lum >= soft_thresh:
                # Un-premultiply white halo
                alpha_f = max(0.0, min(1.0, (250 - lum) / float(250 - soft_thresh + 1)))
                na = int(round(alpha_f * 255))
                if na <= 8:
                    px[x, y] = (0, 0, 0, 0)
                else:
                    # Recover darker underlying ink/color from white blend
                    inv = 1.0 / max(alpha_f, 0.25)
                    nr = max(0, min(255, int((r - 255 * (1 - alpha_f)) * inv)))
                    ng = max(0, min(255, int((g - 255 * (1 - alpha_f)) * inv)))
                    nb = max(0, min(255, int((b - 255 * (1 - alpha_f)) * inv)))
                    px[x, y] = (nr, ng, nb, na)

    return rgba


def remove_all_white(img: Image.Image, thresh: int = 238, soft: int = 195) -> Image.Image:
    """For thin line-only sprites (eyebrows, closed eyes, closed mouth) where
    no interior white sclera exists, knock out near-white smoothly.
    """
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    for y in range(h):
        for x in range(w):
            r, g, b, _ = px[x, y]
            mn = min(r, g, b)
            if mn >= thresh:
                px[x, y] = (0, 0, 0, 0)
            elif mn >= soft:
                alpha_f = (thresh - mn) / float(thresh - soft)
                na = int(round(alpha_f * 255))
                inv = 1.0 / max(alpha_f, 0.25)
                nr = max(0, min(255, int((r - 255 * (1 - alpha_f)) * inv)))
                ng = max(0, min(255, int((g - 255 * (1 - alpha_f)) * inv)))
                nb = max(0, min(255, int((b - 255 * (1 - alpha_f)) * inv)))
                px[x, y] = (nr, ng, nb, na)
    return rgba


def crop_tight(im: Image.Image, pad: int = 2) -> Image.Image:
    bbox = im.getbbox()
    if not bbox:
        return im
    x0, y0, x1, y1 = bbox
    w, h = im.size
    return im.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


def extract_sprite(
    sheet: Image.Image,
    box: tuple[int, int, int, int],
    keep_interior_white: bool,
) -> Image.Image:
    crop = sheet.crop(box)
    if keep_interior_white:
        rgba = remove_exterior_white(crop, bg_thresh=236, soft_thresh=210)
    else:
        rgba = remove_all_white(crop, thresh=236, soft=195)
    return crop_tight(rgba, pad=2)


def place_pair_1to1(
    left_sprite: Image.Image,
    right_sprite: Image.Image,
    left_center: tuple[int, int],
    right_center: tuple[int, int],
) -> Image.Image:
    """Place a left/right sprite pair on the 1024x1024 canvas at exact 1:1 native pixel scale."""
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    for sprite, (cx, cy) in ((left_sprite, left_center), (right_sprite, right_center)):
        sw, sh = sprite.size
        if sw == 0 or sh == 0:
            continue
        canvas.alpha_composite(sprite, (int(round(cx - sw / 2)), int(round(cy - sh / 2))))
    return canvas


def place_center_1to1(
    sprite: Image.Image,
    center: tuple[int, int],
) -> Image.Image:
    """Place a single centered sprite on the 1024x1024 canvas at exact 1:1 native pixel scale."""
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    sw, sh = sprite.size
    if sw == 0 or sh == 0:
        return canvas
    canvas.alpha_composite(sprite, (int(round(center[0] - sw / 2)), int(round(center[1] - sh / 2))))
    return canvas


def split_eye_sclera_and_lashes(raw_crop: Image.Image, is_left: bool) -> tuple[Image.Image, Image.Image]:
    """Build two aligned layers from an empty eye crop in pass_face_parts.jpg:
    1) sclera: closed almond eye aperture connecting upper lash arch to lower lash line,
       filled with clean sclera white + subtle upper-lid shadow (back layer + iris clip mask).
    2) lashes: dark upper/lower eyelashes and crease with all white removed (front layer over iris).
    """
    lashes_full = remove_all_white(raw_crop, thresh=236, soft=190)
    bbox = lashes_full.getbbox()
    if not bbox:
        empty = Image.new("RGBA", raw_crop.size, (0, 0, 0, 0))
        return empty, empty

    x0, y0, x1, y1 = bbox
    pad = 2
    box = (
        max(0, x0 - pad),
        max(0, y0 - pad),
        min(raw_crop.width, x1 + pad),
        min(raw_crop.height, y1 + pad),
    )
    lashes = lashes_full.crop(box)
    w, h = lashes.size
    lpx = lashes.load()

    upper_pts: dict[int, int] = {}
    lower_pts: dict[int, int] = {}
    for x in range(w):
        # Thick dark upper lash arch (ignore thin eyelid crease above it)
        u_ys = [
            y
            for y in range(int(h * 0.18), int(h * 0.74))
            if lpx[x, y][3] > 120 and (lpx[x, y][0] + lpx[x, y][1] + lpx[x, y][2]) // 3 < 125
        ]
        if u_ys:
            runs = []
            start = prev = u_ys[0]
            for y in u_ys[1:]:
                if y <= prev + 2:
                    prev = y
                else:
                    runs.append((start, prev))
                    start = prev = y
            runs.append((start, prev))
            best_run = max(runs, key=lambda r: (r[1] - r[0], r[0]))
            # Tuck sclera 2px under the upper lash so there is zero gap
            upper_pts[x] = best_run[1] - 2

        # Thin lower lash line
        b_ys = [y for y in range(int(h * 0.70), h) if lpx[x, y][3] > 70]
        if b_ys:
            lower_pts[x] = min(b_ys) + 1

    lxs = sorted(lower_pts.keys())
    uxs = sorted(upper_pts.keys())
    if not lxs or not uxs:
        return Image.new("RGBA", (w, h), (0, 0, 0, 0)), lashes

    # Keep sclera strictly inside the real eye opening (never under the outer lash wing)
    if is_left:
        open_x0 = max(uxs[0] + 12, lxs[0] - 8)
        open_x1 = min(uxs[-1] - 2, lxs[-1] + 9)
    else:
        open_x0 = max(uxs[0] + 2, lxs[0] - 9)
        open_x1 = min(uxs[-1] - 12, lxs[-1] + 8)

    top_poly = [(x, upper_pts[x]) for x in range(open_x0, open_x1 + 1) if x in upper_pts]
    bot_y_left = lower_pts[lxs[0]] - 4
    bot_y_right = lower_pts[lxs[-1]] - 4
    bot_poly = [(open_x1, bot_y_right)]
    for x in range(open_x1, open_x0 - 1, -1):
        if x in lower_pts:
            bot_poly.append((x, lower_pts[x]))
    bot_poly.append((open_x0, bot_y_left))

    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).polygon(top_poly + bot_poly, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=0.8))

    sclera = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    spx = sclera.load()
    mpx = mask.load()
    for x in range(w):
        top_y = upper_pts.get(x, int(h * 0.35))
        for y in range(h):
            a = mpx[x, y]
            if a < 14:
                continue
            dy = y - top_y
            if dy < 11:
                t = max(0.0, min(1.0, dy / 11.0))
                r = int(216 + (251 - 216) * t)
                g = int(208 + (249 - 208) * t)
                b = int(226 + (253 - 226) * t)
            else:
                r, g, b = 251, 249, 253
            spx[x, y] = (r, g, b, min(255, int(a * 1.18)))

    return sclera, lashes


def extract_headphones_glow(front_hair_rgba: Image.Image) -> Image.Image:
    """Isolate the glowing pink ▶ triangles on the left & right headphone earcups."""
    glow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    src = front_hair_rgba.load()
    dst = glow.load()
    regions = [(316, 295, 376, 420), (648, 295, 708, 420)]
    for x0, y0, x1, y1 in regions:
        for y in range(y0, y1):
            for x in range(x0, x1):
                r, g, b, a = src[x, y]
                if a < 40:
                    continue
                # Bright pink/white glowing earcup ring & ▶ triangle
                is_pink_glow = (r > 185 and r - g > 45 and b > 105)
                is_white_play = (r > 225 and g > 210 and b > 215)
                if is_pink_glow or is_white_play:
                    dst[x, y] = (255, min(255, int(g * 0.65 + 70)), min(255, int(b * 0.8 + 50)), a)
    # Add a subtle bloom around the extracted glow
    bloom = glow.filter(ImageFilter.GaussianBlur(radius=4))
    out = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    out.alpha_composite(bloom)
    out.alpha_composite(glow)
    return out


def write_psd(layers: list[dict], out_path: Path) -> None:
    """Write a standard uncompressed 8-bit RGBA Adobe Photoshop (.psd) file
    with named layers and visibility flags (compatible with Live2D Cubism,
    Inochi2D, Photoshop, Krita, and GIMP).

    layers: bottom-to-top list of {name: str, image: PIL.Image RGBA, visible: bool}
    """
    width = CANVAS
    height = CANVAS

    # 1. File Header Section (26 bytes)
    header = struct.pack(
        ">4sH6sHIIHH",
        b"8BPS",
        1,          # version 1 (PSD)
        b"\x00" * 6,
        4,          # channels (RGBA)
        height,
        width,
        8,          # depth (8 bits per channel)
        3,          # color mode (RGB)
    )

    # 2. Color Mode Data Section (empty)
    color_mode = struct.pack(">I", 0)

    # 3. Image Resources Section (empty)
    img_resources = struct.pack(">I", 0)

    # 4. Layer and Mask Information Section
    layer_records = bytearray()
    channel_data_blobs = bytearray()

    for layer in layers:
        im: Image.Image = layer["image"].convert("RGBA")
        bbox = im.getbbox()
        if bbox is None:
            left = top = right = bottom = 0
            lw = lh = 0
            planes = [b"", b"", b"", b""]
        else:
            left, top, right, bottom = bbox
            crop = im.crop(bbox)
            lw, lh = crop.size
            r_ch, g_ch, b_ch, a_ch = crop.split()
            # PSD channel order: -1 (alpha), 0 (R), 1 (G), 2 (B)
            planes = [a_ch.tobytes(), r_ch.tobytes(), g_ch.tobytes(), b_ch.tobytes()]

        # Channel info: (channel_id: short, data_length: uint32)
        # Each channel has 2-byte compression=0 (raw) + plane bytes
        ch_ids = (-1, 0, 1, 2)
        layer_records += struct.pack(">iiiiH", top, left, bottom, right, 4)
        for cid, plane in zip(ch_ids, planes):
            layer_records += struct.pack(">hI", cid, 2 + len(plane))
            channel_data_blobs += struct.pack(">H", 0) + plane

        # Blend mode signature + key + opacity + clipping + flags + filler
        visible = layer.get("visible", True)
        flags = 0x00 if visible else 0x02  # bit 1 = hidden
        layer_records += struct.pack(">4s4sBBBB", b"8BIM", b"norm", 255, 0, flags, 0)

        # Extra data: mask (4B=0), blending ranges (4B=0), Pascal layer name (padded to 4B)
        name_bytes = layer["name"].encode("ascii", errors="replace")[:255]
        pascal = bytes([len(name_bytes)]) + name_bytes
        pad = (4 - (len(pascal) % 4)) % 4
        pascal_padded = pascal + (b"\x00" * pad)
        extra = struct.pack(">II", 0, 0) + pascal_padded
        layer_records += struct.pack(">I", len(extra)) + extra

    layer_info_body = struct.pack(">h", len(layers)) + bytes(layer_records) + bytes(channel_data_blobs)
    if len(layer_info_body) % 2 == 1:
        layer_info_body += b"\x00"

    layer_info_section = struct.pack(">I", len(layer_info_body)) + layer_info_body
    global_mask_info = struct.pack(">I", 0)
    layer_and_mask = struct.pack(">I", len(layer_info_section) + len(global_mask_info)) + layer_info_section + global_mask_info

    # 5. Merged Image Data Section (composite of default-visible layers)
    merged = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    for layer in layers:
        if layer.get("visible", True):
            merged.alpha_composite(layer["image"])
    mr, mg, mb, ma = merged.split()
    image_data = struct.pack(">H", 0) + mr.tobytes() + mg.tobytes() + mb.tobytes() + ma.tobytes()

    with open(out_path, "wb") as f:
        f.write(header)
        f.write(color_mode)
        f.write(img_resources)
        f.write(layer_and_mask)
        f.write(image_data)


def main() -> None:
    BACKUP_LAYERS_DIR.mkdir(parents=True, exist_ok=True)
    WEB_LAYERS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Load & extract structural passes
    im_torso = remove_exterior_white(Image.open(PASS_DIR / "pass_torso.jpg"))
    im_head = remove_exterior_white(Image.open(PASS_DIR / "pass_head_base.jpg"))
    # Twin-tails have enclosed gaps between strands and no white regions -> remove all white cleanly
    im_twintails = remove_all_white(Image.open(PASS_DIR / "pass_twintails.jpg"), thresh=240, soft=205)
    im_front = remove_exterior_white(Image.open(PASS_DIR / "pass_front_hair.jpg"))

    # Split twin-tails cleanly at canvas center x=512
    pigtail_L = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    pigtail_L.paste(im_twintails.crop((0, 0, 512, CANVAS)), (0, 0))

    pigtail_R = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    pigtail_R.paste(im_twintails.crop((512, 0, CANVAS, CANVAS)), (512, 0))

    # Extract glowing pink ▶ earcup overlay
    headphones_glow = extract_headphones_glow(im_front)

    # 2. Extract facial sprites from pass_face_parts.jpg
    sheet = Image.open(PASS_DIR / "pass_face_parts.jpg").convert("RGB")

    # Row 0 (y=200..300): 4 eye expression pairs
    eye_open_L = extract_sprite(sheet, (10, 200, 110, 300), keep_interior_white=True)
    eye_open_R = extract_sprite(sheet, (145, 200, 250, 300), keep_interior_white=True)
    eye_half_L = extract_sprite(sheet, (265, 200, 365, 300), keep_interior_white=True)
    eye_half_R = extract_sprite(sheet, (405, 200, 505, 300), keep_interior_white=True)
    eye_happy_L = extract_sprite(sheet, (525, 200, 620, 300), keep_interior_white=False)
    eye_happy_R = extract_sprite(sheet, (660, 200, 755, 300), keep_interior_white=False)
    eye_sleep_L = extract_sprite(sheet, (780, 200, 875, 300), keep_interior_white=False)
    eye_sleep_R = extract_sprite(sheet, (915, 200, 1010, 300), keep_interior_white=False)

    # Row 1 (y=470..560): iris pair, empty sclera+lashes pair (raw crops for closed sclera polygon), eyebrows
    iris_L = extract_sprite(sheet, (35, 470, 105, 560), keep_interior_white=True)
    iris_R = extract_sprite(sheet, (155, 470, 225, 560), keep_interior_white=True)
    eyebase_L_raw = sheet.crop((265, 470, 365, 560))
    eyebase_R_raw = sheet.crop((405, 470, 505, 560))
    brow_neu_L = extract_sprite(sheet, (535, 470, 620, 560), keep_interior_white=False)
    brow_neu_R = extract_sprite(sheet, (660, 470, 750, 560), keep_interior_white=False)
    brow_hap_L = extract_sprite(sheet, (785, 470, 875, 560), keep_interior_white=False)
    brow_hap_R = extract_sprite(sheet, (915, 470, 1005, 560), keep_interior_white=False)

    # Row 2 (y=750..845): 5 lip-sync mouths
    mouth_closed = extract_sprite(sheet, (65, 750, 140, 845), keep_interior_white=False)
    mouth_smile = extract_sprite(sheet, (255, 750, 360, 845), keep_interior_white=True)
    mouth_open_e = extract_sprite(sheet, (465, 750, 560, 845), keep_interior_white=True)
    mouth_open_a = extract_sprite(sheet, (665, 750, 770, 845), keep_interior_white=True)
    mouth_open_o = extract_sprite(sheet, (885, 750, 960, 845), keep_interior_white=True)

    # Split empty eye base into triple-layer closed sclera (back) + clean lashes (front)
    sclera_L, lashes_L = split_eye_sclera_and_lashes(eyebase_L_raw, is_left=True)
    sclera_R, lashes_R = split_eye_sclera_and_lashes(eyebase_R_raw, is_left=False)

    # Place facial sprites onto canonical 1024x1024 canvas at exact 1:1 native scale (no shrinking!)
    ly_eyes_sclera = place_pair_1to1(sclera_L, sclera_R, EYE_L_CENTER, EYE_R_CENTER)
    ly_eyes_iris = place_pair_1to1(iris_L, iris_R, IRIS_L_CENTER, IRIS_R_CENTER)
    ly_eyes_lashes = place_pair_1to1(lashes_L, lashes_R, EYE_L_CENTER, EYE_R_CENTER)
    ly_eyes_open = place_pair_1to1(eye_open_L, eye_open_R, EYE_L_CENTER, EYE_R_CENTER)
    ly_eyes_half = place_pair_1to1(eye_half_L, eye_half_R, (EYE_L_CENTER[0], EYE_L_CENTER[1] + 2), (EYE_R_CENTER[0], EYE_R_CENTER[1] + 2))
    ly_eyes_happy = place_pair_1to1(eye_happy_L, eye_happy_R, (EYE_L_CENTER[0], EYE_L_CENTER[1] + 2), (EYE_R_CENTER[0], EYE_R_CENTER[1] + 2))
    ly_eyes_sleep = place_pair_1to1(eye_sleep_L, eye_sleep_R, (EYE_L_CENTER[0], EYE_L_CENTER[1] + 6), (EYE_R_CENTER[0], EYE_R_CENTER[1] + 6))
    ly_brows_neutral = place_pair_1to1(brow_neu_L, brow_neu_R, BROW_L_CENTER, BROW_R_CENTER)
    ly_brows_happy = place_pair_1to1(brow_hap_L, brow_hap_R, (BROW_L_CENTER[0], BROW_L_CENTER[1] - 4), (BROW_R_CENTER[0], BROW_R_CENTER[1] - 4))

    ly_mouth_closed = place_center_1to1(mouth_closed, MOUTH_CENTER)
    ly_mouth_smile = place_center_1to1(mouth_smile, (MOUTH_CENTER[0], MOUTH_CENTER[1] + 2))
    ly_mouth_e = place_center_1to1(mouth_open_e, (MOUTH_CENTER[0], MOUTH_CENTER[1] + 2))
    ly_mouth_a = place_center_1to1(mouth_open_a, (MOUTH_CENTER[0], MOUTH_CENTER[1] + 4))
    ly_mouth_o = place_center_1to1(mouth_open_o, (MOUTH_CENTER[0], MOUTH_CENTER[1] + 4))

    # Ordered bottom-to-top (exact z-order for Live2D / Inochi2D / Playzi native rig)
    # Triple-layer eyes: 05_eyes_sclera (back) -> 06_eyes_iris (middle, masked) -> 07_eyes_lashes (front)
    layers_spec = [
        {"id": "hair_pigtail_L", "file": "01_hair_pigtail_L.png", "image": pigtail_L, "visible": True, "pivot": [356, 198], "group": "back_hair"},
        {"id": "hair_pigtail_R", "file": "02_hair_pigtail_R.png", "image": pigtail_R, "visible": True, "pivot": [668, 198], "group": "back_hair"},
        {"id": "torso", "file": "03_torso.png", "image": im_torso, "visible": True, "pivot": [512, 980], "group": "body"},
        {"id": "head_base", "file": "04_head_base.png", "image": im_head, "visible": True, "pivot": [512, 470], "group": "head"},
        {"id": "eyes_sclera", "file": "05_eyes_sclera.png", "image": ly_eyes_sclera, "visible": True, "pivot": [512, 347], "group": "eyes"},
        {"id": "eyes_iris", "file": "06_eyes_iris.png", "image": ly_eyes_iris, "visible": True, "pivot": [512, 351], "group": "eyes"},
        {"id": "eyes_lashes", "file": "07_eyes_lashes.png", "image": ly_eyes_lashes, "visible": True, "pivot": [512, 347], "group": "eyes"},
        {"id": "eyes_open", "file": "08_eyes_open.png", "image": ly_eyes_open, "visible": False, "pivot": [512, 347], "group": "eyes_alt"},
        {"id": "eyes_half", "file": "09_eyes_half.png", "image": ly_eyes_half, "visible": False, "pivot": [512, 349], "group": "eyes_alt"},
        {"id": "eyes_happy", "file": "10_eyes_happy.png", "image": ly_eyes_happy, "visible": False, "pivot": [512, 349], "group": "eyes_alt"},
        {"id": "eyes_sleep", "file": "11_eyes_sleep.png", "image": ly_eyes_sleep, "visible": False, "pivot": [512, 353], "group": "eyes_alt"},
        {"id": "eyebrows_neutral", "file": "12_eyebrows_neutral.png", "image": ly_brows_neutral, "visible": True, "pivot": [512, 297], "group": "eyebrows"},
        {"id": "eyebrows_happy", "file": "13_eyebrows_happy.png", "image": ly_brows_happy, "visible": False, "pivot": [512, 293], "group": "eyebrows"},
        {"id": "mouth_closed", "file": "14_mouth_closed.png", "image": ly_mouth_closed, "visible": True, "pivot": [512, 435], "group": "mouth"},
        {"id": "mouth_smile", "file": "15_mouth_smile.png", "image": ly_mouth_smile, "visible": False, "pivot": [512, 437], "group": "mouth"},
        {"id": "mouth_open_e", "file": "16_mouth_open_e.png", "image": ly_mouth_e, "visible": False, "pivot": [512, 437], "group": "mouth"},
        {"id": "mouth_open_a", "file": "17_mouth_open_a.png", "image": ly_mouth_a, "visible": False, "pivot": [512, 439], "group": "mouth"},
        {"id": "mouth_open_o", "file": "18_mouth_open_o.png", "image": ly_mouth_o, "visible": False, "pivot": [512, 439], "group": "mouth"},
        {"id": "front_hair_headphones", "file": "19_front_hair_headphones.png", "image": im_front, "visible": True, "pivot": [512, 240], "group": "front_hair"},
        {"id": "headphones_glow", "file": "20_headphones_glow.png", "image": headphones_glow, "visible": True, "pivot": [512, 350], "group": "fx"},
    ]

    # Clean stale PNGs in backup/web layer folders before writing updated layer set
    expected_files = {spec["file"] for spec in layers_spec}
    for folder in (BACKUP_LAYERS_DIR, WEB_LAYERS_DIR):
        for old_png in folder.glob("*.png"):
            if old_png.name not in expected_files:
                old_png.unlink(missing_ok=True)

    # 3. Save untouched 1024x1024 backup PNGs + optimized 768x768 web PNGs
    manifest_layers = []
    web_layers = {}
    for z, spec in enumerate(layers_spec):
        backup_path = BACKUP_LAYERS_DIR / spec["file"]
        spec["image"].save(backup_path, "PNG", optimize=True)

        web_im = spec["image"].resize((WEB_SIZE, WEB_SIZE), Image.LANCZOS)
        web_path = WEB_LAYERS_DIR / spec["file"]
        web_im.save(web_path, "PNG", optimize=True)

        bbox = spec["image"].getbbox()
        manifest_layers.append({
            "z": z,
            "id": spec["id"],
            "file": spec["file"],
            "group": spec["group"],
            "defaultVisible": spec["visible"],
            "pivot": spec["pivot"],
            "bbox": list(bbox) if bbox else None,
        })
        web_layers[spec["id"]] = {
            "file": f"layers/{spec['file']}",
            "pivot": [round(spec["pivot"][0] / CANVAS, 4), round(spec["pivot"][1] / CANVAS, 4)],
            "group": spec["group"],
        }

    # 4. Save backup manifest.json
    manifest = {
        "name": "Playzi Mascot 2D Rig Source",
        "canvas": [CANVAS, CANVAS],
        "psd": "playzi-mascot.psd",
        "notes": "Untouched 1024x1024 RGBA layers aligned to the same canonical canvas. Ready for Live2D Cubism, Inochi2D, or Playzi native 2D rig.",
        "layers": manifest_layers,
    }
    (SRC_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # 5. Export layered PSD for Live2D Cubism / Inochi2D
    psd_path = SRC_DIR / "playzi-mascot.psd"
    write_psd(
        [{"name": s["id"], "image": s["image"], "visible": s["visible"]} for s in layers_spec],
        psd_path,
    )

    # 6. Save web rig.json for Playzi native 2D engine (preserve saved editor transforms/eyeTracking)
    rig_json_path = WEB_DIR / "rig.json"
    prev_rig = {}
    if rig_json_path.is_file():
        try:
            prev_rig = json.loads(rig_json_path.read_text(encoding="utf-8"))
        except Exception:
            prev_rig = {}
    rig_cfg = {
        "version": max(3, int(prev_rig.get("version", 2)) + 1),
        "canvas": [WEB_SIZE, WEB_SIZE],
        "pivots": {
            "body": [0.5, 0.96],
            "head": [0.5, 0.459],
            "pigtail_L": [0.348, 0.193],
            "pigtail_R": [0.652, 0.193],
            "eyes": [0.5, 0.339],
            "mouth": [0.5, 0.425],
        },
        "eyeTracking": prev_rig.get("eyeTracking", {"rangeX": 5.2, "rangeY": 3.0}),
        "transforms": {k: v for k, v in (prev_rig.get("transforms") or {}).items() if k in web_layers},
        "layers": web_layers,
    }
    rig_json_path.write_text(json.dumps(rig_cfg, indent=2), encoding="utf-8")

    # 7. Save single visual verification composite (Master | Neutral on Dark | Happy Singing on Dark)
    out_scratch = Path(r"C:\Users\Clarex\.gemini\antigravity\brain\ec8ded70-56f6-4655-a267-9e70fa163579\scratch")
    out_scratch.mkdir(parents=True, exist_ok=True)
    panel = 512
    verify = Image.new("RGB", (panel * 3, panel), (18, 18, 28))
    draw = ImageDraw.Draw(verify)

    master_im = Image.open(SRC_DIR / "master_neutral.jpg").convert("RGB").resize((panel, panel), Image.LANCZOS)
    verify.paste(master_im, (0, 0))

    # Stack neutral on dark bg
    neutral_stack = Image.new("RGBA", (CANVAS, CANVAS), (18, 18, 28, 255))
    for s in layers_spec:
        if s["visible"]:
            neutral_stack.alpha_composite(s["image"])
    verify.paste(neutral_stack.convert("RGB").resize((panel, panel), Image.LANCZOS), (panel, 0))

    # Stack happy singing on dark bg
    happy_ids = {"hair_pigtail_L", "hair_pigtail_R", "torso", "head_base", "eyes_happy", "eyebrows_happy", "mouth_open_a", "front_hair_headphones", "headphones_glow"}
    happy_stack = Image.new("RGBA", (CANVAS, CANVAS), (24, 16, 36, 255))
    for s in layers_spec:
        if s["id"] in happy_ids:
            happy_stack.alpha_composite(s["image"])
    verify.paste(happy_stack.convert("RGB").resize((panel, panel), Image.LANCZOS), (panel * 2, 0))

    for i, label in enumerate(("Master JPG", "Layered Neutral (Dark BG)", "Layered Happy+Sing (Dark BG)")):
        draw.rectangle([i * panel, 0, i * panel + 240, 26], fill=(10, 10, 18))
        draw.text((i * panel + 8, 6), label, fill=(255, 255, 255))

    verify_path = out_scratch / "composite_verify.jpg"
    verify.save(verify_path, quality=90)

    print(f"Built {len(layers_spec)} backup PNGs in {BACKUP_LAYERS_DIR}")
    print(f"Exported PSD ({psd_path.stat().st_size // 1024} KB) at {psd_path}")
    print(f"Built {len(layers_spec)} web PNGs + rig.json in {WEB_DIR}")
    print(f"Saved verification composite: {verify_path}")


if __name__ == "__main__":
    main()
