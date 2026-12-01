# One-time builder for Battle Atlas map textures (paper + ink style).
# Input: the original Battle Atlas data folder (dem.npy/H.npy, land.npy, land.geojson, rivers.geojson).
# Output: assets/maps/korea-tex.jpg, korea-height.png, world.jpg, maps.json
# Needs numpy + Pillow only. Usage: python3 build-map-assets.py <src-dir> <out-dir>
import json, sys, numpy as np
from PIL import Image, ImageDraw, ImageFilter
SRC, OUT = sys.argv[1], sys.argv[2]
def _box(a, r, axis):
    if r < 1: return a
    pad = [(0, 0), (0, 0)]; pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad, mode='edge'), axis=axis, dtype=np.float64)
    n = a.shape[axis]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis); lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)
def blur(a, sigma):
    # three box passes approximate a gaussian (numpy only)
    r = max(1, int(round(sigma * 0.9)))
    out = a.astype(np.float32)
    for _ in range(3): out = _box(_box(out, r, 0), r, 1)
    return out
LON0, LON1, LAT0, LAT1 = 118.5, 128.5, 37.5, 43.5; PX, PY = 230.0, 300.0
MW, MH = int((LON1 - LON0) * PX), int((LAT1 - LAT0) * PY)
def m(lon, lat): return ((lon - LON0) * PX, (LAT1 - lat) * PY)
def polys(g): return [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
LANDJ = json.load(open(SRC + '/land.geojson'))['features']
lm = Image.new('L', (MW, MH), 0); ld = ImageDraw.Draw(lm)
for f in LANDJ:
    for p in polys(f['geometry']):
        ring = [m(*c) for c in p[0]]; xs = [x for x, _ in ring]; ys = [y for _, y in ring]
        if max(xs) < 0 or min(xs) > MW or max(ys) < 0 or min(ys) > MH: continue
        ld.polygon(ring, fill=255)
land = np.asarray(lm) > 0
H = np.load(SRC + '/H.npy').astype(np.float32) * land
rng = np.random.default_rng(7)
def tex(scale, amp):
    n = rng.normal(0, 1, (MH // scale + 2, MW // scale + 2)).astype(np.float32)
    return np.asarray(Image.fromarray(n, 'F').resize((MW, MH), Image.BICUBIC)) * amp
PAPER = np.array([236, 228, 208], np.float32)
paper = PAPER + tex(3, 4)[..., None] + tex(40, 6)[..., None]
dist = blur(land.astype(np.float32), 25)
sea = np.array([200, 206, 198], np.float32) - dist[..., None] * np.array([30, 30, 25], np.float32) + tex(60, 5)[..., None]
Hs = blur(H, 1.6)
gy, gx = np.gradient(Hs); sl = np.pi / 2 - np.arctan(np.hypot(gx, gy) / 22.0); asp = np.arctan2(-gx, gy)
hs = np.clip(np.sin(np.radians(40)) * np.sin(sl) + np.cos(np.radians(40)) * np.cos(sl) * np.cos(np.radians(315) - asp), 0, 1)
shadow = np.clip(0.85 - hs, 0, 1); elev = np.clip(H / 1600, 0, 1)
ink = np.clip(shadow * 1.25 + elev * 0.35, 0, 1) * (0.85 + 0.15 * np.clip(tex(8, 1), -1, 1))
landc = paper * (1 - ink[..., None] * 0.72) + np.array([40, 42, 46], np.float32) * ink[..., None] * 0.15
arr = np.where(land[..., None], landc, sea)
edge = np.asarray(lm.filter(ImageFilter.FIND_EDGES).filter(ImageFilter.MaxFilter(3))).astype(np.float32) / 255
edge = edge * np.clip(0.75 + tex(6, 0.4), 0, 1)
arr = arr * (1 - edge[..., None] * 0.85) + np.array([35, 35, 38], np.float32) * edge[..., None] * 0.85
img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)); d = ImageDraw.Draw(img, 'RGBA')
RV = []
for f in json.load(open(SRC + '/rivers.geojson'))['features']:
    if (f['properties'].get('name') or '') in ('Yalu', 'Liao', 'Han', 'Huang', 'Daling', 'Hun', 'Taedong', 'Chongchon'):
        c = f['geometry']['coordinates']; RV += [c] if f['geometry']['type'] == 'LineString' else c
RV.append([(126.6, 40.2), (126.2, 39.9), (125.9, 39.75), (125.6, 39.62), (125.3, 39.56), (125.15, 39.55)])
RV.append([(126.9, 39.6), (126.3, 39.3), (125.75, 39.03), (125.4, 38.85), (125.15, 38.7)])
for l in RV: d.line([m(*p[:2]) for p in l], fill=(70, 95, 120, 220), width=6)
img.save(OUT + '/korea-tex.jpg', quality=90)
hm = np.clip(blur(H, 1.5) / 2800 * 255, 0, 255).astype(np.uint8)
Image.fromarray(hm, 'L').save(OUT + '/korea-height.png')
# Flat detail maps (no height data): same paper/ink look and coast detail as the relief map, for places
# outside it. Built from land.geojson only.
DETAILS = [('korea-south', 124.0, 131.0, 32.5, 38.5)]
detail_info = []
for name, dlon0, dlon1, dlat0, dlat1 in DETAILS:
    DW, DH = int((dlon1 - dlon0) * PX), int((dlat1 - dlat0) * PY)
    def dm(lon, lat): return ((lon - dlon0) * PX, (dlat1 - lat) * PY)
    dl = Image.new('L', (DW, DH), 0); dd = ImageDraw.Draw(dl)
    for f in LANDJ:
        for p in polys(f['geometry']):
            ring = [dm(*c[:2]) for c in p[0]]; xs = [x for x, _ in ring]; ys = [y for _, y in ring]
            if max(xs) < 0 or min(xs) > DW or max(ys) < 0 or min(ys) > DH: continue
            dd.polygon(ring, fill=255)
    dland = np.asarray(dl) > 0
    r4 = np.random.default_rng(11)
    def dtex(scale, amp):
        n = r4.normal(0, 1, (DH // scale + 2, DW // scale + 2)).astype(np.float32)
        return np.asarray(Image.fromarray(n, 'F').resize((DW, DH), Image.BICUBIC)) * amp
    dpaper = PAPER + dtex(3, 4)[..., None] + dtex(40, 6)[..., None]
    ddist = blur(dland.astype(np.float32), 25)
    dsea = np.array([200, 206, 198], np.float32) - ddist[..., None] * np.array([30, 30, 25], np.float32) + dtex(60, 5)[..., None]
    # a light inland shade so land does not look empty without height data
    inland = np.clip(blur(dland.astype(np.float32), 40), 0, 1)
    dpaper = dpaper * (1 - (inland[..., None] - 0.5).clip(0, 1) * 0.12)
    darr = np.where(dland[..., None], dpaper, dsea)
    dedge = np.asarray(dl.filter(ImageFilter.FIND_EDGES).filter(ImageFilter.MaxFilter(3))).astype(np.float32) / 255
    dedge = dedge * np.clip(0.75 + dtex(6, 0.4), 0, 1)
    darr = darr * (1 - dedge[..., None] * 0.85) + np.array([35, 35, 38], np.float32) * dedge[..., None] * 0.85
    dimg = Image.fromarray(np.clip(darr, 0, 255).astype(np.uint8)); ddr = ImageDraw.Draw(dimg, 'RGBA')
    for f in json.load(open(SRC + '/rivers.geojson'))['features']:
        g = f['geometry']; lines = [g['coordinates']] if g['type'] == 'LineString' else g['coordinates']
        for l in lines:
            pts = [dm(*p[:2]) for p in l]
            if any(0 <= x <= DW and 0 <= y <= DH for x, y in pts): ddr.line(pts, fill=(70, 95, 120, 200), width=5)
    dimg.save(OUT + f'/{name}-tex.jpg', quality=90)
    detail_info.append({'name': name, 'lon0': dlon0, 'lon1': dlon1, 'lat0': dlat0, 'lat1': dlat1, 'width': DW, 'height': DH, 'texture': f'{name}-tex.jpg'})
    del dpaper, dsea, darr, dland, ddist, inland, dedge
# East Asia mid-detail base map (60 px per degree) used around and under the relief map
E = {'lon0': 98.0, 'lon1': 152.0, 'lat0': 22.0, 'lat1': 54.0}; EP = 60
EW, EH = int((E['lon1'] - E['lon0']) * EP), int((E['lat1'] - E['lat0']) * EP)
def em(lon, lat): return ((lon - E['lon0']) * EP, (E['lat1'] - lat) * EP)
el = Image.new('L', (EW, EH), 0); ed = ImageDraw.Draw(el)
for f in LANDJ:
    for p in polys(f['geometry']):
        ring = [em(*c[:2]) for c in p[0]]; xs = [x for x, _ in ring]; ys = [y for _, y in ring]
        if max(xs) < 0 or min(xs) > EW or max(ys) < 0 or min(ys) > EH: continue
        ed.polygon(ring, fill=255)
eland = np.asarray(el) > 0
r3 = np.random.default_rng(5)
def etex(scale, amp):
    n = r3.normal(0, 1, (EH // scale + 2, EW // scale + 2)).astype(np.float32)
    return np.asarray(Image.fromarray(n, 'F').resize((EW, EH), Image.BICUBIC)) * amp
epaper = PAPER + etex(3, 4)[..., None] + etex(40, 6)[..., None]
edist = blur(eland.astype(np.float32), 7)
esea = np.array([200, 206, 198], np.float32) - edist[..., None] * np.array([30, 30, 25], np.float32) + etex(30, 5)[..., None]
earr = np.where(eland[..., None], epaper, esea)
eedge = np.asarray(el.filter(ImageFilter.FIND_EDGES)).astype(np.float32) / 255
earr = earr * (1 - eedge[..., None] * 0.8) + np.array([35, 35, 38], np.float32) * eedge[..., None] * 0.8
eimg = Image.fromarray(np.clip(earr, 0, 255).astype(np.uint8)); edr = ImageDraw.Draw(eimg, 'RGBA')
for l in RV: edr.line([em(*p[:2]) for p in l], fill=(70, 95, 120, 200), width=2)
eimg.save(OUT + '/eastasia-tex.jpg', quality=88)
# world globe texture 4096x2048
WW, WH = 8192, 4096
def wm(lon, lat): return ((lon + 180) / 360 * WW, (90 - lat) / 180 * WH)
wl = Image.new('L', (WW, WH), 0); wd = ImageDraw.Draw(wl)
for f in LANDJ:
    for p in polys(f['geometry']): wd.polygon([wm(*c[:2]) for c in p[0]], fill=255)
wland = np.asarray(wl) > 0
del paper, sea, arr, landc, ink, shadow, hs, gy, gx, sl, asp, Hs, earr, epaper, esea
import gc; gc.collect()
r2 = np.random.default_rng(2)
n = np.asarray(Image.fromarray(r2.normal(0, 1, (WH // 32, WW // 32)).astype(np.float32), 'F').resize((WW, WH), Image.BICUBIC))
wdist = blur(wland.astype(np.float32), 18)
wedge = np.asarray(wl.filter(ImageFilter.FIND_EDGES).filter(ImageFilter.MaxFilter(3))).astype(np.float32) / 255
out = np.empty((WH, WW, 3), np.uint8)
for y0 in range(0, WH, 256):
    sl_ = slice(y0, y0 + 256)
    wp = np.array([228, 216, 190], np.float32) + n[sl_, :, None] * 5
    ws = np.array([204, 210, 202], np.float32) - wdist[sl_, :, None] * np.array([28, 28, 24], np.float32)
    wa = np.where(wland[sl_, :, None], wp, ws)
    e = wedge[sl_, :, None]
    wa = wa * (1 - e * 0.85) + np.array([40, 38, 36], np.float32) * e * 0.85
    out[sl_] = np.clip(wa, 0, 255).astype(np.uint8)
Image.fromarray(out).save(OUT + '/world.jpg', quality=88)
json.dump({'korea': {'lon0': LON0, 'lon1': LON1, 'lat0': LAT0, 'lat1': LAT1, 'width': MW, 'height': MH, 'maxHeightM': 2800, 'texture': 'korea-tex.jpg', 'heightmap': 'korea-height.png'},
           'world': {'texture': 'world.jpg', 'width': WW, 'height': WH},
           'eastasia': dict(E, width=EW, height=EH, texture='eastasia-tex.jpg'),
           'details': detail_info}, open(OUT + '/maps.json', 'w'), indent=2)
print('ok', MW, MH, float(H.max()))
