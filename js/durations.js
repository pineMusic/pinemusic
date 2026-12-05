import { safeStorage, saveStorage } from "./lib.js";

const KEY = "pinemusic.durations.v1";
const cache = safeStorage(localStorage, KEY, {});
const pending = new Set();
const listeners = new Set();
const queue = [];
let active = 0;

export function durationFor(path) {
  const value = cache[path];
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function onDuration(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Load audio metadata in the background so track lists can show real lengths. */
export function queueDuration(path, url) {
  if (!path || !url || cache[path] || pending.has(path)) return;
  pending.add(path);
  queue.push({ path, url });
  pump();
}

function pump() {
  while (active < 3 && queue.length) {
    const job = queue.shift();
    active += 1;
    probe(job.url)
      .then((seconds) => {
        if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return;
        cache[job.path] = Math.round(seconds * 10) / 10;
        saveStorage(localStorage, KEY, cache);
        for (const listener of listeners) listener(job.path, cache[job.path]);
      })
      .finally(() => {
        pending.delete(job.path);
        active -= 1;
        pump();
      });
  }
}

function probe(url) {
  return new Promise((resolve) => {
    const audio = new Audio();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeAttribute("src");
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 8000);
    audio.preload = "metadata";
    audio.addEventListener("loadedmetadata", () => finish(Number.isFinite(audio.duration) ? audio.duration : null), {
      once: true,
    });
    audio.addEventListener("error", () => finish(null), { once: true });
    audio.src = url;
  });
}
