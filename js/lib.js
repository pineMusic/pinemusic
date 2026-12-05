export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** Valid #rgb, #rrggbb or #rrggbbaa colour, otherwise "". */
export function hexColor(value = "") {
  const color = String(value).trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color.toLowerCase() : "";
}

export function fmtCount(value) {
  const n = Number(value) || 0;
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  const m = n / 1_000_000;
  return `${m >= 100 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
}

export function fmtFull(value) {
  return new Intl.NumberFormat().format(Number(value) || 0);
}

export function fmtDuration(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return "—:—";
  const mins = Math.floor(total / 60);
  const secs = Math.floor(total % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function fmtLongDuration(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return "0 min";
  const mins = Math.round(total / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  return `${hours} hr ${mins % 60} min`;
}

export function fmtDate(value) {
  if (!value) return "";
  const iso = String(value);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/**
 * Normalised song title, used to match a single with the same song on an
 * album or EP. Guest credits, remaster/version tags and punctuation are
 * ignored; parentheticals like "(Live)" stay distinct.
 */
export function songKey(title = "") {
  return String(title)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[([][^)\]]*\b(feat|ft|featuring|with|prod|remaster|remastered|deluxe|bonus|radio edit|album version|single version)\b[^)\]]*[)\]]/g, " ")
    .replace(/\b(feat\.?|ft\.?|featuring|prod\.?)\b[\s\S]*$/, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function parseRepoUrl(input) {
  if (!input) return null;
  const raw = String(input).trim().replace(/\.git$/i, "");
  if (!raw) return null;

  const github = raw.match(/github\.com[/:]([^/]+)\/([^/?#]+)(?:\/tree\/([^/?#]+))?/i);
  if (github) {
    return { owner: github[1], repo: github[2], branch: github[3] || null };
  }

  const parts = raw.split("/").filter(Boolean);
  if (parts.length >= 2) {
    const branch = parts[2] === "tree" ? parts[3] : null;
    return { owner: parts[0], repo: parts[1], branch: branch || null };
  }
  return null;
}

export function encodePath(path) {
  return String(path)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function debounce(fn, wait = 120) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

let toastHost;

export function toast(message, tone = "default") {
  if (!toastHost) {
    toastHost = document.createElement("div");
    toastHost.className = "toast-host";
    toastHost.setAttribute("role", "status");
    toastHost.setAttribute("aria-live", "polite");
    document.body.append(toastHost);
  }
  const node = document.createElement("div");
  node.className = `toast toast--${tone}`;
  node.innerHTML = `<span class="toast__dot"></span><span>${esc(message)}</span>`;
  toastHost.append(node);
  requestAnimationFrame(() => node.classList.add("is-in"));
  setTimeout(() => {
    node.classList.remove("is-in");
    setTimeout(() => node.remove(), 260);
  }, 3400);
}

export function safeStorage(store, key, fallback) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function saveStorage(store, key, value) {
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    /* storage can be full or blocked; the app still works without caches */
  }
}
