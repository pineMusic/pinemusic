import { CONFIG } from "./config.js";
import { db } from "./db.js";
import { DEMO_ARTISTS, DEMO_RELEASES, loadDemoStreams, saveDemoStreams } from "./demo.js";
import { trackTitleFromPath } from "./media.js";
import { safeStorage, saveStorage, slugify, songKey } from "./lib.js";

export function normalizeRelease(row) {
  const rawTracks = Array.isArray(row.tracks) ? row.tracks : [];
  const tracks = rawTracks
    .map((track) =>
      typeof track === "string"
        ? { path: track, title: trackTitleFromPath(track), genres: [] }
        : {
            path: track?.path || "",
            title: track?.title?.trim() || trackTitleFromPath(track?.path || ""),
            genres: Array.isArray(track?.genres) ? track.genres.filter(Boolean).map(String) : [],
          },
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
    genres: Array.isArray(row.genres) ? row.genres.filter(Boolean).map(String) : [],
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
    banner: row.banner || "",
    banner_color: row.banner_color || "",
    verified: Boolean(row.verified),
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

/** The same song on a single and its album gets one group. */
function songGroup(release, track) {
  return `${slugify(release.artist)}::${songKey(track.title)}`;
}

/** When a song sits on several releases, the single is the one to show. */
function preferCanonical(candidate, current) {
  if (!current) return true;
  const candidateSingle = candidate.type === "single";
  const currentSingle = current.type === "single";
  if (candidateSingle !== currentSingle) return candidateSingle;
  const a = Date.parse(candidate.created_at || "") || 0;
  const b = Date.parse(current.created_at || "") || 0;
  return a <= b;
}

/** One switch per song, plus hand-picked groups of tracks that share a count. */
function normalizeSettings(rows) {
  const map = rows?.library?.song_sync;
  const links = rows?.library?.song_links;
  return {
    song_sync: map && typeof map === "object" ? { ...map } : {},
    song_links: Array.isArray(links)
      ? links
          .filter((link) => link?.id && Array.isArray(link.tracks) && link.tracks.length > 1)
          .map((link) => ({ id: String(link.id), tracks: link.tracks.map(String) }))
      : [],
  };
}

const DEMO_SETTINGS_KEY = "pinemusic.settings";

export const store = {
  demo: !db.configured,
  releases: [],
  artists: [],
  genres: [],
  streams: {},
  weekStreams: {},
  settings: { song_sync: {}, song_links: [] },
  songGroups: new Map(),
  songMembers: new Map(),
  songTotals: new Map(),
  songWeeks: new Map(),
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
      this.genres = [];
      this.streams = loadDemoStreams();
      this.weekStreams = {};
      const demo = safeStorage(localStorage, DEMO_SETTINGS_KEY, null);
      this.settings = normalizeSettings({ library: demo });
      this.indexSongs();
      this.loaded = true;
      this.emit();
      return this;
    }

    try {
      const [rows, streamRows, weekRows, artistRows, settingsRows, genreRows] = await Promise.all([
        db.listReleases(),
        db.listStreams(),
        db.listWeekStreams().catch(() => []),
        db.listArtists().catch(() => []),
        db.getSettings().catch(() => ({})),
        db.listGenres().catch(() => []),
      ]);
      this.settings = normalizeSettings(settingsRows);
      this.releases = rows.map(normalizeRelease).sort(sortReleases);
      this.artists = artistRows.map(normalizeArtist);
      this.genres = Array.isArray(genreRows) ? genreRows : [];
      this.streams = {};
      for (const row of streamRows) {
        if (!row?.release_id || !row?.track_path) continue;
        this.streams[streamKey(row.release_id, row.track_path)] = Number(row.plays) || 0;
      }
      this.weekStreams = {};
      for (const row of weekRows) {
        if (!row?.release_id || !row?.track_path) continue;
        this.weekStreams[streamKey(row.release_id, row.track_path)] = {
          week_plays: Number(row.week_plays) || 0,
          first_day: row.first_day || "",
        };
      }
    } catch (error) {
      this.error = error.message;
      this.releases = [];
      this.artists = [];
      this.genres = [];
      this.streams = {};
      this.weekStreams = {};
      this.settings = { song_sync: {}, song_links: [] };
    }

    this.indexSongs();
    this.loaded = true;
    this.emit();
    return this;
  },

  /** False only when this song was switched off in the master panel. */
  songSynced(group) {
    return this.settings?.song_sync?.[group] !== false;
  },

  /** The indexed group for a track, including hand-picked links. */
  groupFor(release, track) {
    return this.songGroups.get(streamKey(release.id, track.path)) || songGroup(release, track);
  },

  /**
   * Group every track by artist + normalised title and total the group, so
   * a single and the same song on an album report one number.
   */
  indexSongs() {
    this.songGroups.clear();
    this.songMembers.clear();
    this.songTotals.clear();
    this.songWeeks.clear();

    // Hand-picked groups win: a remaster with another title or file still counts once.
    const manual = new Map();
    for (const link of this.settings.song_links || []) {
      for (const key of link.tracks) manual.set(key, `manual:${link.id}`);
    }

    for (const release of this.releases) {
      for (const track of release.tracks) {
        const key = streamKey(release.id, track.path);
        const group = manual.get(key) || songGroup(release, track);
        this.songGroups.set(key, group);
        if (!this.songMembers.has(group)) this.songMembers.set(group, []);
        this.songMembers.get(group).push(key);

        this.songTotals.set(group, (this.songTotals.get(group) || 0) + (this.streams[key] || 0));

        const week = this.weekStreams[key];
        if (!week) continue;
        const current = this.songWeeks.get(group) || { week_plays: 0, first_day: "" };
        const firstDay = week.first_day && (!current.first_day || week.first_day < current.first_day)
          ? week.first_day
          : current.first_day;
        this.songWeeks.set(group, {
          week_plays: (current.week_plays || 0) + (Number(week.week_plays) || 0),
          first_day: firstDay,
        });
      }
    }
  },

  refreshGroupTotal(key) {
    const group = this.songGroups.get(key);
    if (!group) return;
    const members = this.songMembers.get(group) || [key];
    this.songTotals.set(group, members.reduce((sum, member) => sum + (this.streams[member] || 0), 0));
  },

  /** Share (or stop sharing) one song's plays across every release that has it. */
  async setSongSync(group, value) {
    const map = { ...this.settings.song_sync };
    if (value) delete map[group];
    else map[group] = false;
    if (this.demo) {
      saveStorage(localStorage, DEMO_SETTINGS_KEY, { ...this.settings, song_sync: map });
    } else {
      await db.saveSetting("library", { song_sync: map, song_links: this.settings.song_links });
    }
    this.settings = { ...this.settings, song_sync: map };
    this.emit();
    return Boolean(value);
  },

  /** Tracks that share one stream count even with different files or titles. */
  async setSongLinks(links) {
    const next = (Array.isArray(links) ? links : [])
      .filter((link) => link?.id && Array.isArray(link.tracks) && link.tracks.length > 1)
      .map((link) => ({ id: String(link.id), tracks: link.tracks.map(String) }));
    if (this.demo) {
      saveStorage(localStorage, DEMO_SETTINGS_KEY, { ...this.settings, song_links: next });
    } else {
      await db.saveSetting("library", { song_sync: this.settings.song_sync, song_links: next });
    }
    this.settings = { ...this.settings, song_links: next };
    this.indexSongs();
    this.emit();
    return next;
  },

  release(id) {
    return this.releases.find((release) => release.id === id) || null;
  },

  /** Genre display name for an id, falling back to the id itself. */
  genreName(id) {
    return this.genres.find((genre) => genre.id === id)?.name || String(id || "").replace(/-/g, " ");
  },

  streamsFor(releaseId, trackPath) {
    const key = streamKey(releaseId, trackPath);
    const group = this.songGroups.get(key);
    if (group && this.songSynced(group) && this.songTotals.has(group)) return this.songTotals.get(group);
    return this.streams[key] || 0;
  },

  totalFor(release) {
    const seen = new Set();
    let total = 0;
    for (const track of release.tracks) {
      const group = this.groupFor(release, track);
      if (this.songSynced(group)) {
        if (seen.has(group)) continue;
        seen.add(group);
      }
      total += this.streamsFor(release.id, track.path);
    }
    return total;
  },

  totalAll() {
    const seen = new Set();
    let total = 0;
    for (const release of this.releases) {
      for (const track of release.tracks) {
        const group = this.groupFor(release, track);
        if (this.songSynced(group)) {
          if (seen.has(group)) continue;
          seen.add(group);
        }
        total += this.streamsFor(release.id, track.path);
      }
    }
    return total;
  },

  weekFor(releaseId, trackPath) {
    const key = streamKey(releaseId, trackPath);
    const group = this.songGroups.get(key);
    const merged = group && this.songSynced(group) ? this.songWeeks.get(group) : null;
    if (merged) return merged;
    return this.weekStreams[key] || null;
  },

  weekTotalFor(release) {
    const seen = new Set();
    let total = 0;
    for (const track of release.tracks) {
      const group = this.groupFor(release, track);
      if (this.songSynced(group)) {
        if (seen.has(group)) continue;
        seen.add(group);
      }
      total += this.weekFor(release.id, track.path)?.week_plays || 0;
    }
    return total;
  },

  weekTotalForArtist(artist) {
    return artist.releases.reduce((sum, release) => sum + this.weekTotalFor(release), 0);
  },

  /** Earliest day ever recorded for any of the artist's tracks, or "". */
  artistFirstDay(artist) {
    let first = "";
    for (const release of artist.releases) {
      for (const track of release.tracks) {
        const day = this.weekFor(release.id, track.path)?.first_day;
        if (day && (!first || day < first)) first = day;
      }
    }
    return first;
  },

  /** True once a full seven-day window exists (first day 6+ days ago). */
  hasWeekWindow(firstDay) {
    if (!firstDay) return false;
    const start = Date.parse(`${firstDay}T00:00:00Z`);
    if (Number.isNaN(start)) return false;
    return Date.now() - start >= 6 * 24 * 60 * 60 * 1000;
  },

  /**
   * Days the current weekly window actually covers: seven once a full week
   * of history exists, otherwise only the days counted so far.
   */
  weekWindowDays(firstDay) {
    if (!firstDay) return 0;
    const start = Date.parse(`${firstDay}T00:00:00Z`);
    if (Number.isNaN(start)) return 0;
    const days = Math.floor((Date.now() - start) / (24 * 60 * 60 * 1000)) + 1;
    return Math.min(7, Math.max(1, days));
  },

  weekWindowDaysForArtist(artist) {
    return this.weekWindowDays(this.artistFirstDay(artist));
  },

  /**
   * Rolling weekly streams: plays across the last seven days, or across
   * however many days the artist has so far while the first week fills up.
   */
  weeklyStreamsForArtist(artist) {
    return this.weekTotalForArtist(artist);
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
        banner: "",
        banner_color: "",
        verified: false,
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
        banner: "",
        banner_color: "",
        verified: false,
        links: [],
        saved: false,
        releases: [],
      };
      existing.name = artist.name;
      existing.bio = artist.bio;
      existing.image = artist.image;
      existing.banner = artist.banner;
      existing.banner_color = artist.banner_color;
      existing.verified = artist.verified;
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
    const seen = new Set();
    let total = 0;
    for (const release of artist.releases) {
      for (const track of release.tracks) {
        const group = this.groupFor(release, track);
        if (this.songSynced(group)) {
          if (seen.has(group)) continue;
          seen.add(group);
        }
        total += this.streamsFor(release.id, track.path);
      }
    }
    return total;
  },

  topTracks(limit = 5) {
    const rows = [];
    const seen = new Set();
    for (const release of this.releases) {
      release.tracks.forEach((track, index) => {
        const group = this.groupFor(release, track);
        if (this.songSynced(group)) {
          if (seen.has(group)) return;
          seen.add(group);
        }
        rows.push({ release, track, index, plays: this.streamsFor(release.id, track.path) });
      });
    }
    return rows.sort((a, b) => b.plays - a.plays).slice(0, limit);
  },

  /**
   * An artist's Popular tab: ranked on the rolling week once a track has
   * one, otherwise on its all-time stream count.
   */
  popularTracksForArtist(artist, limit = 10) {
    const rows = [];
    const canonical = new Map();
    for (const release of artist.releases) {
      release.tracks.forEach((track, index) => {
        const total = this.streamsFor(release.id, track.path);
        const week = this.weekFor(release.id, track.path);
        const weekPlays = week && this.hasWeekWindow(week.first_day) ? week.week_plays : 0;
        if (!total && !weekPlays) return;
        const row = {
          release,
          track,
          index,
          total,
          weekly: weekPlays > 0,
          metric: weekPlays > 0 ? weekPlays : total,
        };
        const group = this.groupFor(release, track);
        if (!this.songSynced(group)) {
          rows.push(row);
          return;
        }
        const current = canonical.get(group);
        if (!current || preferCanonical(release, current.release)) canonical.set(group, row);
      });
    }
    rows.push(...canonical.values());
    return rows.sort((a, b) => b.metric - a.metric || b.total - a.total).slice(0, limit);
  },

  /** Increment the global counter optimistically, then persist it. */
  async countStream(releaseId, trackPath) {
    const key = streamKey(releaseId, trackPath);
    const previous = this.streams[key] || 0;
    this.streams[key] = previous + 1;
    this.refreshGroupTotal(key);
    this.emit();

    if (this.demo) {
      saveDemoStreams(this.streams);
      return this.streams[key];
    }

    try {
      const value = await db.incrementStream(releaseId, trackPath);
      if (typeof value === "number") this.streams[key] = value;
      this.refreshGroupTotal(key);
      this.emit();
      return this.streams[key];
    } catch (error) {
      this.streams[key] = previous;
      this.refreshGroupTotal(key);
      this.emit();
      throw error;
    }
  },
};
