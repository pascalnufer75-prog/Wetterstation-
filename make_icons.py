"""Erzeugt die App-Icons (Sonne mit Wolke auf blauem Himmel) ohne Fremdpakete."""
import struct, zlib, math, sys, os

def render(n, ss=3):
    N = n * ss
    def sd_circle(x, y, cx, cy, r): return math.hypot(x - cx, y - cy) - r
    def sd_box(x, y, cx, cy, hw, hh, rr):
        qx, qy = abs(x - cx) - hw + rr, abs(y - cy) - hh + rr
        return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - rr
    rows = []
    for j in range(n):
        row = bytearray()
        for i in range(n):
            acc = [0, 0, 0]
            for sj in range(ss):
                for si in range(ss):
                    x = (i * ss + si + .5) / N; y = (j * ss + sj + .5) / N
                    t = y
                    c = (int(47 + (120 - 47) * t), int(127 + (190 - 127) * t), int(214 + (240 - 214) * t))  # Himmel
                    # Sonne
                    sx, sy, sr = .40, .38, .15
                    for k in range(8):
                        a = k * math.pi / 4
                        px, py = sx + math.cos(a) * .235, sy + math.sin(a) * .235
                        ex, ey = x - px, y - py
                        ca, sa = math.cos(a), math.sin(a)
                        u, v = ex * ca + ey * sa, -ex * sa + ey * ca
                        if sd_box(u, v, 0, 0, .05, .016, .016) < 0: c = (255, 214, 64)
                    if sd_circle(x, y, sx, sy, sr) < 0: c = (255, 205, 50)
                    # Wolke
                    d = min(sd_circle(x, y, .42, .66, .13), sd_circle(x, y, .58, .60, .17),
                            sd_circle(x, y, .72, .68, .11), sd_box(x, y, .56, .72, .24, .09, .09))
                    if d < 0: c = (255, 255, 255)
                    for q in range(3): acc[q] += c[q]
            row += bytes(int(v / (ss * ss)) for v in acc)
        rows.append(bytes(row))
    return rows

def png(path, n):
    rows = render(n)
    raw = b"".join(b"\x00" + r for r in rows)
    def ch(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + ch(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + ch(b"IDAT", zlib.compress(raw, 9)) + ch(b"IEND", b""))

if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    for name, n in (("apple-touch-icon.png", 180), ("icon-192.png", 192), ("icon-512.png", 512)):
        png(os.path.join(out, name), n)
