#!/usr/bin/env python3
"""
Compile Rooftop's original Solar Beam color emoji PNGs (with country/region flags rendered from
public-domain google/region-flags SVGs) into:
  1. Cross-platform OpenType CBDT/CBLC color emoji font (`clients/desktop/assets/fonts/rooftop-emoji.ttf`)
     matching NotoColorEmoji strike metrics (136x128 PNG8+alpha strikes, unitsPerEm=2048,
     ascent=1900, descent=-500) so GPUI's ParleyTextSystem rasterizes identically on Linux,
     macOS, and Windows:
       - All 1,906 Unicode 16.0 base emojis (single codepoints, U+FE0F variants,
         multi-codepoint ZWJ ligatures, 259 ISO Regional Indicator flags, 3 subdivision tag
         flags, and 12 keycaps)
       - All 323 x 5 = 1,615 Fitzpatrick skin-tone variants (real cel-shaded skin recoloring,
         never downgraded to yellow)
       - All 48 visible standalone component glyphs (0-9#*, U+20E3, 26 Regional Indicator tiles,
         5 Fitzpatrick swatches, 4 hair components) so no visible Unicode codepoint ever vanishes
  2. Compact cross-platform WebP sprite sheets for Web, iOS, and Android:
       - `cat-0.webp` .. `cat-8.webp` ordered identically to `shared/emoji-catalog.json` (16 cols)
       - `skin-0.webp` .. `skin-4.webp` matching `cat-1.webp` slot coordinates for all 323
         skin-toneable People & Body emojis across the 5 Fitzpatrick tones

Usage:
  python3 clients/desktop/tools/build-emoji-font.py \
      --catalog shared/emoji-catalog.json \
      --in-dir DIR \
      --skin-masks-dir MASK_DIR \
      --out clients/desktop/assets/fonts/rooftop-emoji.ttf \
      --sprites-out clients/web/public/assets/emojis
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from fontTools.fontBuilder import FontBuilder
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables.C_B_D_T_ import cbdt_bitmap_format_17
from fontTools.ttLib.tables.E_B_D_T_ import SmallGlyphMetrics
from fontTools.ttLib.tables.E_B_L_C_ import (
    BitmapSizeTable,
    SbitLineMetrics,
    Strike,
    eblc_index_sub_table_1,
)
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
from fontTools.ttLib.tables._g_l_y_f import Glyph
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString

RI_START = 0x1F1E6
RI_END = 0x1F1FF
SKIN_TONES = (0x1F3FB, 0x1F3FC, 0x1F3FD, 0x1F3FE, 0x1F3FF)
SPRITE_COLS = 16

# Genuine non-spacing invisible format/tag controls allowed as zero-width glyphs.
# Every visible codepoint (0-9#*, U+20E3, Regional Indicators, skin swatches, hair components)
# MUST have a real visible CBDT bitmap in `--in-dir`.
INVISIBLE_CONTROL_CPS = {0xFE0F, 0x200D} | set(range(0xE0020, 0xE0080))

# Exact 63 entries in Apple category 1 (`people`) that do NOT take Fitzpatrick skin-tone modifiers
# in Unicode 16.0 CLDR (`emoji-test.txt`). All other 323 entries in category 1 take all 5 tones.
NON_SKIN_CAT1_GLYPHS = frozenset({
    "🦾", "🦿", "🧠", "🫀", "🫁", "🦷", "🦴", "👀", "👁", "👅", "👄", "🫦",
    "🧞", "🧞‍♂", "🧞‍♀", "🧟", "🧟‍♂", "🧟‍♀", "🧌", "👯", "👯‍♂", "👯‍♀",
    "🤺", "⛷", "🤼", "🤼‍♂", "🤼‍♀",
    "👨‍👩‍👦", "👨‍👩‍👧", "👨‍👩‍👧‍👦", "👨‍👩‍👦‍👦", "👨‍👩‍👧‍👧",
    "👨‍👨‍👦", "👨‍👨‍👧", "👨‍👨‍👧‍👦", "👨‍👨‍👦‍👦", "👨‍👨‍👧‍👧",
    "👩‍👩‍👦", "👩‍👩‍👧", "👩‍👩‍👧‍👦", "👩‍👩‍👦‍👦", "👩‍👩‍👧‍👧",
    "👨‍👦", "👨‍👦‍👦", "👨‍👧", "👨‍👧‍👦", "👨‍👧‍👧",
    "👩‍👦", "👩‍👦‍👦", "👩‍👧", "👩‍👧‍👦", "👩‍👧‍👧",
    "🗣", "👤", "👥", "🫂", "👪", "🧑‍🧑‍🧒", "🧑‍🧑‍🧒‍🧒", "🧑‍🧒", "🧑‍🧒‍🧒", "👣", "🫆",
})

# Exact 7 uniform-two-tone ZWJ couples in Unicode 16.0 where both people take the same modifier.
UNIFORM_TWO_TONE_GLYPHS = frozenset({
    "🧑‍🤝‍🧑",
    "👩‍❤‍💋‍👨", "👨‍❤‍💋‍👨", "👩‍❤‍💋‍👩",
    "👩‍❤‍👨", "👨‍❤‍👨", "👩‍❤‍👩",
})

# Fitzpatrick 5-tone HSV remapping tuned for Rooftop DA warm painterly cel-shading.
# Preserves dark charcoal ink outlines, pure white speculars/eyes/teeth, and non-yellow outfits.
FITZPATRICK_PROFILES = (
    # 0: U+1F3FB Light (warm peach-ivory)
    {"h": 27.0, "s_mul": 0.38, "s_add": 0.07, "v_mul": 1.01, "v_add": 0.03},
    # 1: U+1F3FC Medium-Light (warm cream-tan)
    {"h": 27.5, "s_mul": 0.49, "s_add": 0.06, "v_mul": 0.94, "v_add": 0.01},
    # 2: U+1F3FD Medium (warm golden-brown)
    {"h": 26.5, "s_mul": 0.62, "s_add": 0.08, "v_mul": 0.80, "v_add": -0.02},
    # 3: U+1F3FE Medium-Dark (rich chestnut)
    {"h": 24.5, "s_mul": 0.68, "s_add": 0.10, "v_mul": 0.62, "v_add": -0.03},
    # 4: U+1F3FF Dark (deep warm espresso)
    {"h": 22.0, "s_mul": 0.62, "s_add": 0.08, "v_mul": 0.44, "v_add": -0.02},
)


def is_regional_indicator(cp: int) -> bool:
    return RI_START <= cp <= RI_END


def cp_glyph_name(cp: int) -> str:
    return f"u{cp:04X}"


def seq_glyph_name(cps: list[int]) -> str:
    return "_".join(cp_glyph_name(c) for c in cps)


def strip_fe0f(emoji: str) -> str:
    return emoji.replace("\uFE0F", "")


def canonical_png_key(emoji: str) -> str:
    return "_".join(f"u{ord(c):04X}" for c in emoji if ord(c) != 0xFE0F)


def recolor_fitzpatrick(im: Image.Image, skin_mask: Image.Image, tone_idx: int) -> Image.Image:
    """Recolor skin pixels strictly within an explicit per-emoji alpha matte to Fitzpatrick tone 0..4."""
    cfg = FITZPATRICK_PROFILES[tone_idx]
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32)
    mask_l = skin_mask.convert("L")
    if mask_l.size != (arr.shape[1], arr.shape[0]):
        mask_l = mask_l.resize((arr.shape[1], arr.shape[0]), Image.Resampling.BILINEAR)
    mask = np.asarray(mask_l, dtype=np.float32) / 255.0
    r, g, b = arr[..., 0] / 255.0, arr[..., 1] / 255.0, arr[..., 2] / 255.0

    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    df = mx - mn

    h = np.zeros_like(mx)
    nz = df > 1e-5
    r_m = nz & (mx == r)
    g_m = nz & (mx == g) & (~r_m)
    b_m = nz & (~r_m) & (~g_m)
    h[r_m] = (60.0 * ((g[r_m] - b[r_m]) / df[r_m])) % 360.0
    h[g_m] = (60.0 * ((b[g_m] - r[g_m]) / df[g_m]) + 120.0) % 360.0
    h[b_m] = (60.0 * ((r[b_m] - g[b_m]) / df[b_m]) + 240.0) % 360.0

    s = np.where(mx > 1e-5, df / np.maximum(mx, 1e-5), 0.0)
    v = mx

    hue_shift = (h - 39.0) * 0.28
    nh = np.clip(cfg["h"] + hue_shift, 12.0, 36.0) / 60.0
    ns = np.clip(s * cfg["s_mul"] + cfg["s_add"] * (1.0 - 0.35 * v), 0.0, 0.95)
    nv = np.clip(v * cfg["v_mul"] + cfg["v_add"] * s, 0.08, 0.99)

    c = nv * ns
    x = c * (1.0 - np.abs((nh % 2.0) - 1.0))
    m = nv - c
    nr, ng, nb = c + m, x + m, m

    out = arr.copy()
    out[..., 0] = np.clip((r * (1.0 - mask) + nr * mask) * 255.0, 0, 255)
    out[..., 1] = np.clip((g * (1.0 - mask) + ng * mask) * 255.0, 0, 255)
    out[..., 2] = np.clip((b * (1.0 - mask) + nb * mask) * 255.0, 0, 255)
    return Image.fromarray(out.astype(np.uint8), "RGBA")


def encode_strike_image(im: Image.Image, colors: int = 256) -> bytes:
    """Normalize an RGBA emoji image to a 136x128 indexed RGBA PNG strike."""
    rgba = im.convert("RGBA")
    if rgba.size == (136, 128):
        canvas = rgba
    else:
        if rgba.size != (128, 128):
            rgba = rgba.resize((128, 128), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (136, 128), (0, 0, 0, 0))
        canvas.paste(rgba, (4, 0), rgba)
    quant = canvas.quantize(
        colors=colors,
        method=Image.Quantize.FASTOCTREE,
        dither=Image.Dither.NONE,
    )
    buf = io.BytesIO()
    quant.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def encode_strike_png(path: str, colors: int = 256) -> bytes:
    with Image.open(path) as im:
        return encode_strike_image(im, colors=colors)


def _chunk_rules(rules: list[str], max_per_lookup: int = 1200) -> list[list[str]]:
    """Split large GSUB ligature rule lists so every lookup stays well under the 64 KB LookupType 4 limit."""
    return [rules[i : i + max_per_lookup] for i in range(0, len(rules), max_per_lookup)]


def _assemble_font(
    cmap: dict[int, str],
    uvs_fe0f: list[tuple[int, None]],
    lookups: list[tuple[str, list[str]]],
    bitmap_pngs: list[tuple[str, bytes]],
    zero_width_glyphs: list[str],
    out_ttf: str,
    family_name: str = "Rooftop Emoji",
) -> None:
    zw_order = [".notdef"] + [g for g in zero_width_glyphs if g != ".notdef"]
    first_bitmap_idx = len(zw_order)
    glyph_order = zw_order + [g for g, _ in bitmap_pngs]

    fb = FontBuilder(2048, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf({g: Glyph() for g in glyph_order})

    metrics = {g: (0, 0) for g in zw_order}
    for gname, _ in bitmap_pngs:
        metrics[gname] = (2550, 0)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=1900, descent=-500, lineGap=0)
    fb.setupNameTable({
        "familyName": family_name,
        "styleName": "Regular",
        "uniqueFontIdentifier": "RooftopEmoji-2.1",
        "fullName": family_name,
        "version": "Version 2.100",
        "psName": "RooftopEmoji-Regular",
    })
    fb.setupOS2(
        sTypoAscender=1900,
        sTypoDescender=-500,
        sTypoLineGap=0,
        usWinAscent=1900,
        usWinDescent=500,
        sxHeight=1000,
        sCapHeight=1400,
        achVendID="RFTP",
    )
    fb.setupPost()

    font = fb.font
    font["head"].xMin = 0
    font["head"].yMin = -500
    font["head"].xMax = 2550
    font["head"].yMax = 1900
    # Without glyf, fontTools does not recompute hhea: set real width so GPUI never culls leading emojis.
    font["hhea"].advanceWidthMax = 2550

    # CBDT-only bitmap color font (matches NotoColorEmoji.ttf; drop empty glyf/loca)
    del font["glyf"]
    del font["loca"]
    font["maxp"].tableVersion = 0x00005000

    cblc = newTable("CBLC")
    cblc.version = 3.0
    cbdt = newTable("CBDT")
    cbdt.version = 3.0

    strike = Strike()
    bst = BitmapSizeTable()
    bst.ppemX = 109
    bst.ppemY = 109
    bst.bitDepth = 32
    bst.flags = 1  # horizontal
    bst.colorRef = 0
    bst.startGlyphIndex = first_bitmap_idx
    bst.endGlyphIndex = len(glyph_order) - 1

    hori = SbitLineMetrics()
    hori.ascender = 101
    hori.descender = -27
    hori.widthMax = 136
    hori.caretSlopeNumerator = 0
    hori.caretSlopeDenominator = 0
    hori.caretOffset = 0
    hori.minOriginSB = 0
    hori.minAdvanceSB = 0
    hori.maxBeforeBL = 0
    hori.minAfterBL = 0
    hori.pad1 = 0
    hori.pad2 = 0
    bst.hori = hori

    vert = SbitLineMetrics()
    for k in vars(hori):
        setattr(vert, k, 0)
    bst.vert = vert
    strike.bitmapSizeTable = bst

    sub = eblc_index_sub_table_1(None, font)
    sub.indexFormat = 1
    sub.imageFormat = 17
    sub.firstGlyphIndex = first_bitmap_idx
    sub.lastGlyphIndex = len(glyph_order) - 1
    sub.names = [g for g, _ in bitmap_pngs]
    strike.indexSubTables = [sub]
    cblc.strikes = [strike]

    strike_data = {}
    for gname, png_bytes in bitmap_pngs:
        g = cbdt_bitmap_format_17(b"", font)
        m = SmallGlyphMetrics()
        m.height = 128
        m.width = 136
        m.BearingX = 0
        m.BearingY = 101
        m.Advance = 136
        g.metrics = m
        g.imageData = png_bytes
        strike_data[gname] = g

    cbdt.strikeData = [strike_data]
    font["CBLC"] = cblc
    font["CBDT"] = cbdt

    if uvs_fe0f:
        uvs = CmapSubtable.newSubtable(14)
        uvs.platformID = 0
        uvs.platEncID = 5
        uvs.language = 0
        uvs.cmap = {}
        uvs.uvsDict = {0xFE0F: sorted(set(uvs_fe0f))}
        font["cmap"].tables.append(uvs)

    fea_blocks = []
    refs = []
    for lk_name, rules in lookups:
        if not rules:
            continue
        fea_blocks.append(f"lookup {lk_name} {{\n" + "\n".join(rules) + f"\n}} {lk_name};")
        refs.append(f"  lookup {lk_name};")
    if fea_blocks:
        fea = "\n".join(fea_blocks) + "\nfeature ccmp {\n" + "\n".join(refs) + "\n} ccmp;\n"
        addOpenTypeFeaturesFromString(font, fea)

    os.makedirs(os.path.dirname(os.path.abspath(out_ttf)), exist_ok=True)
    font.save(out_ttf)

    rf = TTFont(out_ttf)
    size_kb = os.path.getsize(out_ttf) / 1024.0
    lk_types = [lk.LookupType for lk in rf["GSUB"].table.LookupList.Lookup] if "GSUB" in rf else []
    print(
        f"Built {out_ttf}: {len(rf['CBDT'].strikeData[0])} color glyphs, "
        f"{len(zero_width_glyphs)} invisible controls, "
        f"{size_kb:.1f} KB ({size_kb/1024:.2f} MB), GSUB types={lk_types}"
    )


def build_from_catalog(
    catalog_path: str,
    in_dir: str,
    skin_masks_dir: str,
    out_ttf: str,
    sprites_out: str | None = None,
    sprite_cell: int = 80,
    webp_quality: int = 86,
    colors: int = 256,
    skin_colors: int = 128,
    family_name: str = "Rooftop Emoji",
) -> None:
    """Build `rooftop-emoji.ttf` and all WebP sprite sheets (`cat-0..8` + `skin-0..4`)."""
    cat_data = json.loads(Path(catalog_path).read_text(encoding="utf-8"))
    in_path = Path(in_dir)
    masks_path = Path(skin_masks_dir)

    entries: list[tuple[int, str, str, Path]] = []
    missing: list[str] = []
    missing_masks: list[str] = []
    for cat_idx, cat in enumerate(cat_data):
        for em, _kw in cat[4]:
            key = canonical_png_key(em)
            png_file = in_path / f"{key}.png"
            if not png_file.exists():
                missing.append(f"{em} ({key})")
            else:
                entries.append((cat_idx, em, key, png_file))
                if cat_idx == 1 and strip_fe0f(em) not in NON_SKIN_CAT1_GLYPHS:
                    if not (masks_path / f"{key}.png").exists():
                        missing_masks.append(f"{em} ({key})")

    if missing:
        raise FileNotFoundError(
            f"Missing {len(missing)} emoji PNGs in {in_dir} (first 15: {missing[:15]})"
        )
    if missing_masks:
        raise FileNotFoundError(
            f"Missing {len(missing_masks)} per-emoji skin alpha mattes in {skin_masks_dir} "
            f"(first 15: {missing_masks[:15]})"
        )

    def is_skin_toneable(cat_idx: int, em: str) -> bool:
        return cat_idx == 1 and strip_fe0f(em) not in NON_SKIN_CAT1_GLYPHS

    def load_skin_mask(key: str) -> Image.Image:
        with Image.open(masks_path / f"{key}.png") as m_im:
            return m_im.convert("L")

    # 1. Build 9 category WebP sprite sheets + 5 Fitzpatrick skin-tone sheets (aligned to cat-1 grid)
    if sprites_out:
        sp_dir = Path(sprites_out)
        sp_dir.mkdir(parents=True, exist_ok=True)
        total_cat_bytes = 0
        for cat_idx, cat in enumerate(cat_data):
            items = cat[4]
            rows = max(1, (len(items) + SPRITE_COLS - 1) // SPRITE_COLS)
            sheet = Image.new("RGBA", (SPRITE_COLS * sprite_cell, rows * sprite_cell), (0, 0, 0, 0))
            for idx, (em, _kw) in enumerate(items):
                key = canonical_png_key(em)
                with Image.open(in_path / f"{key}.png") as src:
                    cell_im = src.convert("RGBA")
                    if cell_im.size != (sprite_cell, sprite_cell):
                        cell_im = cell_im.resize((sprite_cell, sprite_cell), Image.Resampling.LANCZOS)
                    c = idx % SPRITE_COLS
                    r = idx // SPRITE_COLS
                    sheet.paste(cell_im, (c * sprite_cell, r * sprite_cell), cell_im)
            dest = sp_dir / f"cat-{cat_idx}.webp"
            sheet.save(dest, format="WEBP", quality=webp_quality, method=6)
            sz = dest.stat().st_size
            total_cat_bytes += sz
            print(f"  sprite {dest.name}: {len(items):3d} emojis ({SPRITE_COLS}x{rows} @ {sprite_cell}px) = {sz/1024:.1f} KB")
        print(f"Total category WebP sprites (9 files): {total_cat_bytes/1024:.1f} KB ({total_cat_bytes/(1024*1024):.2f} MB)")

        # Skin-tone sheets mirror cat-1 (People & Body) exact coordinates so TS needs zero secondary index
        people_items = cat_data[1][4]
        p_rows = max(1, (len(people_items) + SPRITE_COLS - 1) // SPRITE_COLS)
        total_skin_bytes = 0
        for tone_idx in range(len(SKIN_TONES)):
            sheet = Image.new("RGBA", (SPRITE_COLS * sprite_cell, p_rows * sprite_cell), (0, 0, 0, 0))
            drawn = 0
            for idx, (em, _kw) in enumerate(people_items):
                if not is_skin_toneable(1, em):
                    continue
                key = canonical_png_key(em)
                skin_mask = load_skin_mask(key)
                with Image.open(in_path / f"{key}.png") as src:
                    toned = recolor_fitzpatrick(src, skin_mask, tone_idx)
                    if toned.size != (sprite_cell, sprite_cell):
                        toned = toned.resize((sprite_cell, sprite_cell), Image.Resampling.LANCZOS)
                    c = idx % SPRITE_COLS
                    r = idx // SPRITE_COLS
                    sheet.paste(toned, (c * sprite_cell, r * sprite_cell), toned)
                    drawn += 1
            dest = sp_dir / f"skin-{tone_idx}.webp"
            sheet.save(dest, format="WEBP", quality=max(80, webp_quality - 2), method=6)
            sz = dest.stat().st_size
            total_skin_bytes += sz
            print(f"  sprite {dest.name}: {drawn:3d} toned emojis ({SPRITE_COLS}x{p_rows} @ {sprite_cell}px) = {sz/1024:.1f} KB")
        print(f"Total skin-tone WebP sprites (5 files): {total_skin_bytes/1024:.1f} KB ({total_skin_bytes/(1024*1024):.2f} MB)")

    # 2. Assemble OpenType CBDT/CBLC font covering ALL 1,906 base emojis + 1,615 Fitzpatrick variants + 48 components
    cmap: dict[int, str] = {}
    zero_width_glyphs: list[str] = []
    zw_set: set[str] = {".notdef"}
    bitmap_pngs: list[tuple[str, bytes]] = []
    bitmap_set: set[str] = set()
    uvs_fe0f: list[tuple[int, None]] = []
    fe0f_subs: list[str] = []
    flag_rules: list[tuple[int, str]] = []
    skin_zwj_rules: list[tuple[int, str]] = []
    lig_rules: list[tuple[int, str]] = []
    skin_single_rules: list[tuple[int, str]] = []
    seen_flag_lhs: set[tuple[str, ...]] = set()
    seen_skin_zwj_lhs: set[tuple[str, ...]] = set()
    seen_lig_lhs: set[tuple[str, ...]] = set()
    seen_skin_single_lhs: set[tuple[str, ...]] = set()

    def ensure_cp(cp: int) -> str:
        """Ensure `cp` is in `cmap`: invisible controls stay zero-width; every visible cp MUST have a real PNG."""
        if cp in cmap:
            return cmap[cp]
        gname = cp_glyph_name(cp)
        cmap[cp] = gname
        if cp in INVISIBLE_CONTROL_CPS:
            if gname not in zw_set and gname not in bitmap_set:
                zw_set.add(gname)
                zero_width_glyphs.append(gname)
            return gname
        comp_png = in_path / f"{gname}.png"
        if not comp_png.exists():
            raise FileNotFoundError(
                f"Missing visible component PNG for U+{cp:04X} ({comp_png}); "
                "non-control codepoints must never be registered as zero-width glyphs"
            )
        if gname not in bitmap_set:
            bitmap_set.add(gname)
            bitmap_pngs.append((gname, encode_strike_png(str(comp_png), colors=colors)))
        return gname

    # Register invisible combiners + visible Fitzpatrick swatches & keycap frame up front
    for cp in (0xFE0F, 0x200D, 0x20E3, *SKIN_TONES):
        ensure_cp(cp)

    singles: list[tuple[int, str, list[int], int, Path]] = []
    multis: list[tuple[int, str, list[int], list[int], Path]] = []
    for cat_idx, em, _key, png_file in entries:
        cps = [ord(c) for c in em]
        core = [c for c in cps if c != 0xFE0F]
        if len(core) == 1:
            singles.append((cat_idx, em, cps, core[0], png_file))
        else:
            multis.append((cat_idx, em, cps, core, png_file))

    # Pass A: Single-codepoint catalog emojis (+ real Fitzpatrick 5-tone bitmaps for skin-toneable ones)
    for cat_idx, em, _cps, base_cp, png_file in singles:
        gname = cp_glyph_name(base_cp)
        if gname in bitmap_set:
            continue
        cmap[base_cp] = gname
        bitmap_set.add(gname)
        with Image.open(png_file) as base_im:
            base_rgba = base_im.convert("RGBA")
            bitmap_pngs.append((gname, encode_strike_image(base_rgba, colors=colors)))
            uvs_fe0f.append((base_cp, None))
            fe0f_subs.append(f"  sub {gname} uFE0F by {gname};")
            if is_skin_toneable(cat_idx, em):
                skin_mask = load_skin_mask(canonical_png_key(em))
                for tone_idx, tone_cp in enumerate(SKIN_TONES):
                    toned_gname = f"{gname}_t{tone_idx}"
                    bitmap_set.add(toned_gname)
                    toned_im = recolor_fitzpatrick(base_rgba, skin_mask, tone_idx)
                    bitmap_pngs.append((toned_gname, encode_strike_image(toned_im, colors=skin_colors)))
                    tone_g = cp_glyph_name(tone_cp)
                    for lhs in ((gname, tone_g), (gname, "uFE0F", tone_g)):
                        if lhs not in seen_skin_single_lhs:
                            seen_skin_single_lhs.add(lhs)
                            skin_single_rules.append((len(lhs), f"  sub {' '.join(lhs)} by {toned_gname};"))

    # Pass B: Multi-codepoint catalog sequences (flags, ZWJ, keycaps) + real Fitzpatrick 5-tone ZWJ bitmaps
    for cat_idx, em, cps, core, png_file in multis:
        gname = seq_glyph_name(core)
        if gname in bitmap_set:
            continue
        for cp in cps:
            ensure_cp(cp)
        bitmap_set.add(gname)

        with Image.open(png_file) as base_im:
            base_rgba = base_im.convert("RGBA")
            bitmap_pngs.append((gname, encode_strike_image(base_rgba, colors=colors)))

            is_ri_flag = len(core) == 2 and all(is_regional_indicator(c) for c in core)
            is_subdiv_flag = (0x1F3F4 in cps and 0xE007F in cps)

            # Base sequence variants (exact, FE0F-stripped, and optional trailing FE0F on ZWJ)
            seq_variants: set[tuple[int, ...]] = {tuple(cps), tuple(core)}
            if 0x200D in core:
                if cps[-1] == 0xFE0F:
                    seq_variants.add(tuple(cps[:-1]))
                else:
                    seq_variants.add(tuple(cps) + (0xFE0F,))
                # Also allow omitting inner FE0F while keeping trailing FE0F
                if cps[-1] == 0xFE0F:
                    seq_variants.add(tuple(core) + (0xFE0F,))

            target_list = flag_rules if (is_ri_flag or is_subdiv_flag) else lig_rules
            target_seen = seen_flag_lhs if (is_ri_flag or is_subdiv_flag) else seen_lig_lhs
            for var in seq_variants:
                g_seq = tuple(cmap[c] for c in var)
                if len(g_seq) < 2 or g_seq in target_seen:
                    continue
                target_seen.add(g_seq)
                target_list.append((len(g_seq), f"  sub {' '.join(g_seq)} by {gname};"))

            # Real Fitzpatrick 5-tone variants for skin-toneable ZWJ People & Body sequences
            if 0x200D in core and is_skin_toneable(cat_idx, em):
                is_two_tone = strip_fe0f(em) in UNIFORM_TWO_TONE_GLYPHS
                skin_mask = load_skin_mask(canonical_png_key(em))
                for tone_idx, tone_cp in enumerate(SKIN_TONES):
                    toned_gname = f"{gname}_t{tone_idx}"
                    bitmap_set.add(toned_gname)
                    toned_im = recolor_fitzpatrick(base_rgba, skin_mask, tone_idx)
                    bitmap_pngs.append((toned_gname, encode_strike_image(toned_im, colors=skin_colors)))

                    t_vars: set[tuple[int, ...]] = set()
                    if is_two_tone:
                        # Tone after BOTH core[0] and core[-1] (with & without inner/trailing FE0F)
                        t_vars.add((core[0], tone_cp, *core[1:], tone_cp))
                        # Exact Unicode 16.0 form keeps U+FE0F after U+2764 heart if present in cps
                        t_cps = (cps[0], tone_cp, *cps[1:], tone_cp)
                        t_vars.add(t_cps)
                    else:
                        # Tone right after first person codepoint (covers all 316 single-tone ZWJ emojis)
                        t_vars.add((core[0], tone_cp, *core[1:]))
                        if cps[-1] == 0xFE0F:
                            t_vars.add((core[0], tone_cp, *core[1:], 0xFE0F))
                        if len(cps) >= 2 and cps[1] == 0xFE0F:
                            t_vars.add((cps[0], tone_cp, *cps[2:]))
                            t_vars.add((cps[0], 0xFE0F, tone_cp, *cps[2:]))
                        else:
                            t_vars.add((cps[0], tone_cp, *cps[1:]))
                            if cps[-1] == 0xFE0F:
                                t_vars.add((cps[0], tone_cp, *cps[1:-1]))

                    for var in t_vars:
                        g_seq = tuple(cmap[c] for c in var)
                        if len(g_seq) < 2 or g_seq in seen_skin_zwj_lhs:
                            continue
                        seen_skin_zwj_lhs.add(g_seq)
                        skin_zwj_rules.append((len(g_seq), f"  sub {' '.join(g_seq)} by {toned_gname};"))

    # Sort every ligature lookup strictly LONGEST FIRST!
    flag_rules.sort(key=lambda pair: (-pair[0], pair[1]))
    skin_zwj_rules.sort(key=lambda pair: (-pair[0], pair[1]))
    lig_rules.sort(key=lambda pair: (-pair[0], pair[1]))
    skin_single_rules.sort(key=lambda pair: (-pair[0], pair[1]))

    # Priority order in `feature ccmp`:
    # 1. emoji_flags (259 ISO RI pairs + 3 subdivision tag flags)
    # 2. emoji_skin_zwj (real toned ZWJ people/couples BEFORE single-glyph toning!)
    # 3. emoji_ligatures (non-toned ZWJ + keycaps)
    # 4. emoji_skin_single (real toned single hands/people; preserves mixed-tone couples as [👩🏻][🤝][👨🏿])
    # 5. emoji_fe0f (trailing VS16 cleanup on single emojis)
    lookups: list[tuple[str, list[str]]] = []
    if flag_rules:
        lookups.append(("emoji_flags", [r for _, r in flag_rules]))
    for i, chunk in enumerate(_chunk_rules([r for _, r in skin_zwj_rules], 900)):
        lookups.append((f"emoji_skin_zwj_{i}", chunk))
    for i, chunk in enumerate(_chunk_rules([r for _, r in lig_rules], 900)):
        lookups.append((f"emoji_ligatures_{i}", chunk))
    if skin_single_rules:
        lookups.append(("emoji_skin_single", [r for _, r in skin_single_rules]))
    if fe0f_subs:
        lookups.append(("emoji_fe0f", fe0f_subs))

    _assemble_font(
        cmap=cmap,
        uvs_fe0f=uvs_fe0f,
        lookups=lookups,
        bitmap_pngs=bitmap_pngs,
        zero_width_glyphs=zero_width_glyphs,
        out_ttf=out_ttf,
        family_name=family_name,
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Compile Rooftop DA emoji CBDT font and WebP sprite sheets.")
    ap.add_argument("--catalog", required=True, help="Path to shared/emoji-catalog.json")
    ap.add_argument("--in-dir", required=True, help="Directory of canonical <key>.png 128x128 RGBA emoji & component PNGs")
    ap.add_argument("--skin-masks-dir", required=True, help="Directory of explicit 128x128 L-mode per-emoji skin alpha mattes")
    ap.add_argument("--out", required=True, help="Output rooftop-emoji.ttf path")
    ap.add_argument("--sprites-out", help="Optional output directory for cat-0..8.webp and skin-0..4.webp sprite sheets")
    ap.add_argument("--sprite-cell", type=int, default=80, help="Pixel size per cell in WebP sprite sheets (default 80)")
    ap.add_argument("--webp-quality", type=int, default=86, help="WebP quality for category sprite sheets (default 86)")
    ap.add_argument("--colors", type=int, default=256, help="PNG8 palette size for base CBDT strikes (default 256)")
    ap.add_argument("--skin-colors", type=int, default=128, help="PNG8 palette size for skin-tone CBDT strikes (default 128)")
    ap.add_argument("--family", default="Rooftop Emoji")
    args = ap.parse_args()
    build_from_catalog(
        catalog_path=args.catalog,
        in_dir=args.in_dir,
        skin_masks_dir=args.skin_masks_dir,
        out_ttf=args.out,
        sprites_out=args.sprites_out,
        sprite_cell=args.sprite_cell,
        webp_quality=args.webp_quality,
        colors=args.colors,
        skin_colors=args.skin_colors,
        family_name=args.family,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
