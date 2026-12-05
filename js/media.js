import { CONFIG } from "./config.js";
import { encodePath, parseRepoUrl, safeStorage, saveStorage } from "./lib.js";

const CACHE_KEY = "pinemusic.media.v1";
const CACHE_TTL = 2 * 60 * 1000;
const COVER_EXTENSIONS = /\.(jpe?g|png|webp|avif|gif)$/i;
const AUDIO_EXTENSIONS = /\.(mp3|wav|m4a|ogg|oga|flac|aac|opus)$/i;
const VISUAL_EXTENSIONS = /\.(mp4|webm|mov|m4v|jpe?g|png|webp|avif|gif)$/i;
const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|avif|gif)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export class MediaLibrary {
  constructor(repoUrl = CONFIG.mediaRepoUrl) {
    const parsed = parseRepoUrl(repoUrl);
    this.owner = parsed?.owner || "";
    this.repo = parsed?.repo || "";
    this.branch = CONFIG.mediaBranch || parsed?.branch || "";
    this.covers = [];
    this.tracks = [];
    this.visuals = [];
    this.artistImages = [];
    this.banners = [];
    this.ready = false;
    this.loading = false;
    this.error = null;
  }

  get configured() {
    return Boolean(this.owner && this.repo);
  }

  get slug() {
    return this.configured ? `${this.owner}/${this.repo}` : "";
  }

  get repoUrl() {
    return this.configured ? `https://github.com/${this.owner}/${this.repo}` : "";
  }

  /** Public URL for a file inside the media repo. */
  raw(path) {
    if (!path) return "";
    if (/^(https?:|data:|blob:)/i.test(path)) return path;
    if (!this.configured) return path;
    return `https://raw.githubusercontent.com/${this.owner}/${this.repo}/${this.branch || "main"}/${encodePath(path)}`;
  }

  /** Resolve a stored cover/track reference to something a browser can load. */
  urlFor(path) {
    if (!path) return "";
    if (/^(https?:|data:|blob:)/i.test(path)) return path;
    if (path.startsWith("assets/")) return new URL(path, document.baseURI).href;
    if (!this.configured) return path.replace(/^\/+/, "");
    return this.raw(path);
  }

  async ensure() {
    if (!this.configured) {
      this.error = "No media repository configured.";
      return this;
    }
    if (this.ready || this.loading) return this;
    await this.load();
    return this;
  }

  async load({ force = false } = {}) {
    if (!this.configured) return this;

    const cacheKey = `${CACHE_KEY}:${this.slug}`;
    const cached = safeStorage(sessionStorage, cacheKey, null);
    if (!force && cached && Date.now() - cached.at < CACHE_TTL) {
      this.apply(cached, cached.branch || this.branch);
      return this;
    }

    this.loading = true;
    this.error = null;
    try {
      if (!this.branch) {
        const info = await githubFetch(`/repos/${this.owner}/${this.repo}`);
        this.branch = info.default_branch || "main";
      }
      const tree = await githubFetch(
        `/repos/${this.owner}/${this.repo}/git/trees/${encodeURIComponent(this.branch)}?recursive=1`,
      );
      const files = (tree.tree || []).filter((entry) => entry.type === "blob");
      const covers = files
        .filter((entry) => entry.path.startsWith("covers/") && COVER_EXTENSIONS.test(entry.path))
        .map((entry) => ({ path: entry.path, name: entry.path.slice(7), size: entry.size }))
        .sort((a, b) => collator.compare(a.name, b.name));
      const tracks = files
        .filter((entry) => entry.path.startsWith("music/") && AUDIO_EXTENSIONS.test(entry.path))
        .map((entry) => ({ path: entry.path, name: entry.path.slice(6), size: entry.size }))
        .sort((a, b) => collator.compare(a.name, b.name));
      const visuals = files
        .filter((entry) => entry.path.startsWith("visuals/") && VISUAL_EXTENSIONS.test(entry.path))
        .map((entry) => ({ path: entry.path, name: entry.path.slice(8), size: entry.size }))
        .sort((a, b) => collator.compare(a.name, b.name));
      const artistImages = files
        .filter((entry) => entry.path.startsWith("artists/") && IMAGE_EXTENSIONS.test(entry.path))
        .map((entry) => ({ path: entry.path, name: entry.path.slice(8), size: entry.size }))
        .sort((a, b) => collator.compare(a.name, b.name));
      const banners = files
        .filter((entry) => entry.path.startsWith("banners/") && IMAGE_EXTENSIONS.test(entry.path))
        .map((entry) => ({ path: entry.path, name: entry.path.slice(8), size: entry.size }))
        .sort((a, b) => collator.compare(a.name, b.name));

      saveStorage(sessionStorage, cacheKey, { at: Date.now(), branch: this.branch, covers, tracks, visuals, artistImages, banners });
      this.apply({ covers, tracks, visuals, artistImages, banners }, this.branch);
    } catch (error) {
      this.error = error.message;
      if (!this.branch) this.branch = "main";
      this.ready = true;
    } finally {
      this.loading = false;
    }
    return this;
  }

  apply(data, branch) {
    if (branch) this.branch = branch;
    this.covers = data.covers || [];
    this.tracks = data.tracks || [];
    this.visuals = data.visuals || [];
    this.artistImages = data.artistImages || [];
    this.banners = data.banners || [];
    this.ready = true;
    this.error = null;
  }
}

async function githubFetch(path) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (response.status === 403) {
    throw new Error("GitHub API rate limit reached. Try again in a few minutes.");
  }
  if (response.status === 404) {
    throw new Error("Media repository not found. Check the link and that the repo is public.");
  }
  if (!response.ok) {
    throw new Error(`GitHub API error (${response.status}).`);
  }
  return response.json();
}

/** True for video files the browser can loop in the now-playing panel. */
export function isVideoPath(path) {
  return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(String(path));
}

/** Turn "music/01 - First Light.mp3" into "01 - First Light". */
export function trackTitleFromPath(path) {
  const file = String(path).split("/").pop() || path;
  return file
    .replace(AUDIO_EXTENSIONS, "")
    .replace(/^\d{1,3}[\s._-]+/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
