"""Иконки расширения (16/32/48/128) — без зависимостей.

Знак: тёмная плитка + монограмма «A» (Allowlist) белым, перекладина — акцентным
эмеральдом. Читается в 16px, не пересекается с типовыми «глобус/щит» прокси-иконками.
"""
import struct, zlib, os, math

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SS = 512

TILE_TOP = (26, 32, 42)     # #1a202a
TILE_BOTTOM = (15, 19, 25)  # #0f1319
ACCENT = (47, 191, 113)     # #2fbf71
FG = (233, 238, 245)        # #e9eef5

# плечи «A» и перекладина (координаты -1..1)
APEX = (0.00, -0.56)
FOOT_L = (-0.56, 0.58)
FOOT_R = (0.56, 0.58)
BAR_Y = 0.08
BAR_T = 0.52  # доля длины плеча, где стоит перекладина

ARM_R = 0.086
BAR_R = 0.058


def clamp(v, a=0.0, b=1.0):
    return a if v < a else b if v > b else v


def rounded_rect_sdf(x, y, half, r):
    qx = abs(x) - (half - r)
    qy = abs(y) - (half - r)
    ax, ay = max(qx, 0.0), max(qy, 0.0)
    return math.hypot(ax, ay) + min(max(qx, qy), 0.0) - r


def capsule_sdf(px, py, ax, ay, bx, by, r):
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    L2 = vx * vx + vy * vy
    t = 0.0 if L2 == 0 else clamp((wx * vx + wy * vy) / L2)
    return math.hypot(wx - vx * t, wy - vy * t) - r


def mix(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def blend(dst, src, cov):
    return tuple(dst[i] + (src[i] - dst[i]) * cov for i in range(3))


def render(size):
    # перекладина: точки на плечах на высоте BAR_Y (интерполяция apex→foot)
    t = (BAR_Y - APEX[1]) / (FOOT_L[1] - APEX[1])
    bar_l = (APEX[0] + (FOOT_L[0] - APEX[0]) * t + 0.025, BAR_Y)
    bar_r = (APEX[0] + (FOOT_R[0] - APEX[0]) * t - 0.025, BAR_Y)

    arms = [(APEX, FOOT_L), (APEX, FOOT_R)]
    bar = (bar_l, bar_r)

    buf = bytearray()
    inv = 1.0 / SS
    for j in range(SS):
        row = bytearray()
        ty = (j + 0.5) * inv * 2 - 1
        for i in range(SS):
            tx = (i + 0.5) * inv * 2 - 1
            cov = clamp(0.5 - rounded_rect_sdf(tx, ty, 0.94, 0.40) * SS * 0.5)
            if cov <= 0:
                row += bytes((0, 0, 0, 0))
                continue

            rgb = mix(TILE_TOP, TILE_BOTTOM, clamp((ty + 1) / 2))

            sd_arm = min(capsule_sdf(tx, ty, a[0][0], a[0][1], a[1][0], a[1][1], ARM_R * 2) for a in arms)
            rgb = blend(rgb, FG, clamp(0.5 - sd_arm * SS * 0.5))

            sd_bar = capsule_sdf(tx, ty, bar[0][0], bar[0][1], bar[1][0], bar[1][1], BAR_R * 2)
            rgb = blend(rgb, ACCENT, clamp(0.5 - sd_bar * SS * 0.5))

            row += bytes((int(rgb[0]), int(rgb[1]), int(rgb[2]), int(round(255 * cov))))
        buf += row

    factor = SS // size
    out = bytearray()
    for y in range(size):
        out.append(0)
        for x in range(size):
            acc = [0, 0, 0, 0]
            for dy in range(factor):
                base = ((y * factor + dy) * SS + x * factor) * 4
                for dx in range(factor):
                    o = base + dx * 4
                    for c in range(4):
                        acc[c] += buf[o + c]
            n = factor * factor
            out += bytes((acc[0] // n, acc[1] // n, acc[2] // n, acc[3] // n))
    return bytes(out)


def png(size, raw):
    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = os.path.join(OUT, "icon%d.png" % size)
        with open(path, "wb") as f:
            f.write(png(size, render(size)))
        print("wrote", path)
