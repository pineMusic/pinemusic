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
        const avg = [r / count, g / count, b / count];
        // Push the average away from grey so dark artwork still gives a colour,
        // then lift it out of black: a near-black cover must not tint to nothing.
        const luma = 0.2126 * avg[0] + 0.7152 * avg[1] + 0.0722 * avg[2];
        let vivid = avg.map((value) => luma + (value - luma) * 1.9);
        const peak = Math.max(...vivid, 1);
        const target = Math.min(190, Math.max(120, peak));
        vivid = vivid.map((value) => Math.round(Math.max(0, Math.min(255, (value * target) / peak))));
        const result = {
          glow: rgba(vivid, 0.5),
          base: rgba(vivid.map((value) => Math.round(value * 0.7)), 0.45),
          deep: rgba(vivid.map((value) => Math.round(value * 0.4)), 0.9),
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
