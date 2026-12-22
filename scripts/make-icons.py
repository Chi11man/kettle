#!/usr/bin/env python3
"""Draws the Kettle app icon (white kettle on teal) and writes PNGs to src/go/.

Standard library only. Run from the repo root:  python3 -I scripts/make-icons.py
"""
import math
import os
import struct
import sys
import zlib

BG = (15, 118, 110)       # teal
FG = (255, 255, 255)
SS = 4                    # supersampling per axis, for smooth edges


def inside(x, y):
    """Is unit-square point (x, y) on the kettle? y grows downwards."""
    # Body: an ellipse with the bottom cut flat.
    if ((x - 0.5) / 0.27) ** 2 + ((y - 0.6) / 0.21) ** 2 <= 1 and y <= 0.77:
        return True
    # Base plate.
    if 0.27 <= x <= 0.73 and 0.75 <= y <= 0.79:
        return True
    # Lid and knob.
    if ((x - 0.5) / 0.16) ** 2 + ((y - 0.41) / 0.05) ** 2 <= 1:
        return True
    if (x - 0.5) ** 2 + (y - 0.335) ** 2 <= 0.035 ** 2:
        return True
    # Handle: the top half of a ring over the body.
    r = math.hypot(x - 0.5, y - 0.45)
    if y <= 0.45 and 0.17 <= r <= 0.215:
        return True
    # Spout: a slanted quadrilateral to the right.
    if 0.7 <= x <= 0.87:
        t = (x - 0.7) / 0.17
        top = 0.56 - t * 0.14
        bottom = 0.68 - t * 0.2
        if top <= y <= bottom:
            return True
    return False


def render(size):
    rows = []
    for py in range(size):
        row = bytearray([0])  # filter type 0
        for px in range(size):
            hits = 0
            for sy in range(SS):
                for sx in range(SS):
                    if inside((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size):
                        hits += 1
            a = hits / (SS * SS)
            row += bytes(round(BG[i] * (1 - a) + FG[i] * a) for i in range(3))
        rows.append(bytes(row))
    return b"".join(rows)


def png(size):
    def chunk(kind, data):
        c = kind + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)  # 8-bit RGB, no alpha (iOS prefers opaque)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(render(size), 9)) + chunk(b"IEND", b"")


def main():
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "go")
    os.makedirs(out, exist_ok=True)
    for name, size in (("apple-touch-icon.png", 180), ("icon-192.png", 192), ("icon-512.png", 512)):
        path = os.path.join(out, name)
        with open(path, "wb") as f:
            f.write(png(size))
        print(f"wrote {os.path.relpath(path)} ({size}x{size})", file=sys.stderr)


if __name__ == "__main__":
    main()
