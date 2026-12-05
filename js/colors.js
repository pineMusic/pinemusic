/* Average colour of an artwork, used to tint the side panels like Spotify. */

const cache = new Map();
const pending = new Map();

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Resolve { glow, base, deep } colours for an image URL.
 * glow is a light translucent wash, base a mid tone, deep near-black.
 * Resolves null when the image cannot be sampled (offline, CORS, broken).
 */
export function averageColors(url) {
  if (!url) return Promise.resolve(null);
  if (cache.has(url)) return Promise.resolve(cache.get(url));
  if (pending.has(url)) return pending.get(url);

  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      try {
        const size = 18;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          count += 1;
        }
        if (!count) {
          resolve(null);
          return;
        }
        const avg = [r / count, g / count, b / count].map((value) => Math.round(value));
        // Keep the tint dark enough for light text, whatever the artwork.
        const peak = Math.max(...avg);
        const scale = peak > 168 ? 168 / peak : 1;
        const tuned = avg.map((value) => Math.round(value * scale));
        const result = {
          glow: rgba(tuned, 0.42),
          base: rgba(tuned.map((value) => Math.round(value * 0.6)), 0.5),
          deep: rgba(tuned.map((value) => Math.round(value * 0.22)), 0.72),
        };
        cache.set(url, result);
        resolve(result);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });

  pending.set(url, promise);
  return promise;
}
