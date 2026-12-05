import { CONFIG } from "./config.js";
import { db } from "./db.js";
import { DEMO_ARTISTS, DEMO_RELEASES, loadDemoStreams, saveDemoStreams } from "./demo.js";
import { trackTitleFromPath } from "./media.js";
import { slugify } from "./lib.js";

export function normalizeRelease(row) {
  const rawTracks = Array.isArray(row.tracks) ? row.tracks : [];
  const tracks = rawTracks
    .map((track) =>
      typeof track === "string"
        ? { path: track, title: trackTitleFromPath(track) }
        : { path: track?.path || "", title: track?.title?.trim() || trackTitleFromPath(track?.path || "") },
    )
    .filter((track) => track.path);

  const type = ["album", "ep", "single"].includes(row.type) ? row.type : "single";
  const year = Number(row.year) || null;

  return {
    id: String(row.id),
    title: row.title?.trim() || "Untitled",
    artist: row.artist?.trim() || CONFIG.artistName,
    type,
    year,
    released_on: row.released_on || null,
    cover: row.cover || "",
    visual: row.visual || "",
    description: row.description || "",
    tracks,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

export function normalizeArtist(row) {
  const name = row.name?.trim() || "Unknown artist";
  const links = Array.isArray(row.links)
    ? row.links
        .filter((link) => link && (link.url || link.href))
        .map((link) => ({ label: link.label?.trim() || "Link", url: link.url || link.href }))
    : [];
  return {
    id: row.id || slugify(name),
    name,
    bio: row.bio || "",
    image: row.image || "",
    links,
    created_at: row.created_at || null,
  };
}

function sortReleases(a, b) {
  const aDate = Date.parse(a.created_at || "") || 0;
  const bDate = Date.parse(b.created_at || "") || 0;
  if (aDate !== bDate) return bDate - aDate;
  return (b.year || 0) - (a.year || 0);
}

function streamKey(releaseId, trackPath) {
  return `${releaseId}::${trackPath}`;
}

export const store = {
  demo: !db.configured,
  releases: [],
  artists: [],
  streams: {},
  error: null,
  loaded: false,
  listeners: new Set(),

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  },

  emit() {
    for (const listener of this.listeners) listener(this);
  },

  async load() {
    this.demo = !db.configured;
    this.error = null;

    if (this.demo) {
      this.releases = DEMO_RELEASES.map(normalizeRelease).sort(sortReleases);
      this.artists = DEMO_ARTISTS.map(normalizeArtist);
      this.streams = loadDemoStreams();
      this.loaded = true;
      this.emit();
      return this;
    }

    try {
      const [rows, streamRows, artistRows] = await Promise.all([
        db.listReleases(),
        db.listStreams(),
        db.listArtists().catch(() => []),
      ]);
      this.releases = rows.map(normalizeRelease).sort(sortReleases);
      this.artists = artistRows.map(normalizeArtist);
      this.streams = {};
      for (const row of streamRows) {
        if (!row?.release_id || !row?.track_path) continue;
        this.streams[streamKey(row.release_id, row.track_path)] = Number(row.plays) || 0;
      }
    } catch (error) {
      this.error = error.message;
      this.releases = [];
      this.artists = [];
      this.streams = {};
    }

    this.loaded = true;
    this.emit();
    return this;
  },

  release(id) {
    return this.releases.find((release) => release.id === id) || null;
  },

  streamsFor(releaseId, trackPath) {
    return this.streams[streamKey(releaseId, trackPath)] || 0;
  },

  totalFor(release) {
    return release.tracks.reduce((sum, track) => sum + this.streamsFor(release.id, track.path), 0);
  },

  totalAll() {
    return this.releases.reduce((sum, release) => sum + this.totalFor(release), 0);
  },

  /** Saved profiles merged with every artist name used by a release. */
  artistEntries() {
    const entries = new Map();
    for (const release of this.releases) {
      const id = slugify(release.artist);
      if (!id) continue;
      const existing = entries.get(id) || {
        id,
        name: release.artist,
        bio: "",
        image: "",
        links: [],
        saved: false,
        releases: [],
      };
      existing.releases.push(release);
      entries.set(id, existing);
    }
    for (const artist of this.artists) {
      const existing = entries.get(artist.id) || {
        id: artist.id,
        name: artist.name,
        bio: "",
        image: "",
        links: [],
        saved: false,
        releases: [],
      };
      existing.name = artist.name;
      existing.bio = artist.bio;
      existing.image = artist.image;
      existing.links = artist.links;
      existing.saved = true;
      entries.set(artist.id, existing);
    }
    return [...entries.values()].sort((a, b) => {
      if (b.releases.length !== a.releases.length) return b.releases.length - a.releases.length;
      return a.name.localeCompare(b.name);
    });
  },

  artistFor(id) {
    return this.artistEntries().find((artist) => artist.id === id) || null;
  },

  totalForArtist(artist) {
    return artist.releases.reduce((sum, release) => sum + this.totalFor(release), 0);
  },

  topTracks(limit = 5) {
    const rows = [];
    for (const release of this.releases) {
      release.tracks.forEach((track, index) => {
        rows.push({ release, track, index, plays: this.streamsFor(release.id, track.path) });
      });
    }
    return rows.sort((a, b) => b.plays - a.plays).slice(0, limit);
  },

  /** Increment the global counter optimistically, then persist it. */
  async countStream(releaseId, trackPath) {
    const key = streamKey(releaseId, trackPath);
    const previous = this.streams[key] || 0;
    this.streams[key] = previous + 1;
    this.emit();

    if (this.demo) {
      saveDemoStreams(this.streams);
      return this.streams[key];
    }

    try {
      const value = await db.incrementStream(releaseId, trackPath);
      if (typeof value === "number") this.streams[key] = value;
      this.emit();
      return this.streams[key];
    } catch (error) {
      this.streams[key] = previous;
      this.emit();
      throw error;
    }
  },
};
