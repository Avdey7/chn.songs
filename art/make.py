"""Draws the app's artwork: python3 art/make.py (needs numpy, scipy, pillow).
silk-list.jpg, silk-0.jpg .. silk-11.jpg = one sheet of colour with slow folds, one per key.
grain.png = the matte film grain that lies over the key tiles."""
import os
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, zoom

HERE = os.path.dirname(os.path.abspath(__file__))
W, H = 860, 480
# one colour per key (pitch class), all inside dusk: blue, violet, rose and back
KEYS = {0: "#3f6296", 7: "#4d5f9f", 2: "#5e589e", 9: "#73529a", 4: "#87508c", 11: "#975272",
        6: "#9c5b60", 1: "#84596c", 8: "#6f597f", 3: "#5b5b87", 10: "#4a608a", 5: "#406689"}
LIST = ["#131f42", "#25306b", "#45408a", "#6f4f98", "#8d5c9c"]
SEEDS = [9, 5, 21, 8]

lin = lambda c: np.where(c <= .04045, c / 12.92, ((np.maximum(c, 0) + .055) / 1.055) ** 2.4)
def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)
M1 = np.array([[.4122214708, .5363325363, .0514459929], [.2119034982, .6806995451, .1073969566], [.0883024619, .2817188376, .6299787005]])
M2 = np.array([[.2104542553, .793617785, -.0040720468], [1.9779984951, -2.428592205, .4505937099], [.0259040371, .7827717662, -.808675766]])
lab = lambda c: np.cbrt(lin(np.asarray(c, float)) @ M1.T) @ M2.T
rgb = lambda L: srgb((L @ np.linalg.inv(M2).T) ** 3 @ np.linalg.inv(M1).T)
hx = lambda s: np.array([int(s[i:i + 2], 16) / 255 for i in (1, 3, 5)])

def tone(L, dl, sat=1, deg=0):
    t = np.radians(deg); a, b = L[1] * sat, L[2] * sat
    return np.array([L[0] + dl, a * np.cos(t) - b * np.sin(t), a * np.sin(t) + b * np.cos(t)])
def noise(r, cy, cx, h=400):
    z = zoom(r.standard_normal((cy + 4, cx + 4)), (h / cy, W / cx), order=3)[h // cy:, W // cx:][:H, :W]
    return z / z.std()
def silk(L, seed):
    r = np.random.default_rng(seed); L = np.array(sorted(L, key=lambda c: c[0]))
    y, x = np.mgrid[0:H, 0:W]; u, v = x / 400, y / 400
    q, p = noise(r, 1, 2) * .30, noise(r, 2, 3) * .13
    f = (u * .55 + v * .95) * 2.1 + q * 2.2 + p * 1.8
    s = .5 + .5 * np.sin(f * 1.9) + .16 * np.sin(f * 4.3 + q * 3); t = (s - s.min()) / (s.max() - s.min())
    k = np.linspace(0, 1, len(L)); out = np.stack([np.interp(t, k, L[:, i]) for i in range(3)], -1)
    out[..., 0] += np.cos(f * 1.9) * .022
    a = rgb(out); y_ = lin(a) @ np.array([.2126, .7152, .0722])       # white text needs 4.5:1 anywhere
    a = srgb(lin(a) * gaussian_filter(np.minimum(1, .17 / np.maximum(y_, 1e-6)), 6)[..., None])
    return np.clip(a + np.random.default_rng(1).uniform(-.5, .5, a.shape) / 255, 0, 1)  # no banding
def save(a, name): Image.fromarray((a * 255 + .5).astype("uint8")).save(os.path.join(HERE, name), quality=93, subsampling=0, optimize=True, progressive=True)

if __name__ == "__main__":
    save(silk([lab(hx(c)) for c in LIST], 21), "silk-list.jpg")
    for i, (k, c) in enumerate(KEYS.items()):
        L = lab(hx(c))
        save(silk([tone(L, -.25, .9, -14), tone(L, -.17, 1.1, -10), tone(L, -.04, 1.15), tone(L, .03, 1.15, 12), tone(L, .08, 1.05, 6)], SEEDS[i % 4]), "silk-%d.jpg" % k)
    r = np.random.default_rng(3); n = gaussian_filter(r.standard_normal((150, 150)), .62, mode="wrap"); n /= n.std()
    soft = gaussian_filter(r.standard_normal((150, 150)), 7, mode="wrap"); soft /= soft.std(); n = n * .85 + soft * .35
    g = np.zeros((150, 150, 4), "uint8"); g[..., :3] = np.where(n > 0, 255, 0)[..., None]; g[..., 3] = np.clip(np.abs(n) * 15, 0, 60)
    Image.fromarray(g).save(os.path.join(HERE, "grain.png"), optimize=True)
