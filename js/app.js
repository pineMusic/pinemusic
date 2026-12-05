import { CONFIG } from "./config.js";
import { MediaLibrary, isVideoPath } from "./media.js";
import { Player } from "./player.js";
import { store } from "./store.js";
import { durationFor, onDuration, queueDuration } from "./durations.js";
import { account } from "./account.js";
import { db } from "./db.js";
import { averageColors } from "./colors.js";
import { icons } from "./icons.js";
import {
  $,
  $$,
  esc,
  fmtCount,
  fmtDate,
  fmtDuration,
  fmtFull,
  debounce,
  hexColor,
  slugify,
  saveStorage,
  toast,
} from "./lib.js";

const media = new MediaLibrary();
const player = new Player($("#audio"), { onCount: handleCount });

const refs = {
  view: $("#view"),
  search: $("#search"),
  sidebarRecent: $("#sidebar-recent"),
  sidebarAccount: $("#sidebar-account"),
  globalPlays: $("#global-plays"),
  globalPlaysTop: $("#global-plays-top"),
  demoPill: $("#demo-pill"),
  demoBanner: $("#demo-banner"),
  now: {
    title: $("#now-title"),
    meta: $("#now-meta"),
    media: $("#now-media"),
    artistLink: $("#now-artist-link"),
    artistName: $("#now-artist-name"),
    artistArt: $("#now-artist-art"),
    artistMonogram: $("#now-artist-monogram"),
    week: $("#now-rail-week"),
  },
  player: {
    title: $("#player-title"),
    artist: $("#player-artist"),
    art: $("#player-art"),
    play: $("#btn-play"),
    prev: $("#btn-prev"),
    next: $("#btn-next"),
    shuffle: $("#btn-shuffle"),
    repeat: $("#btn-repeat"),
    seek: $("#seek"),
    current: $("#time-current"),
    total: $("#time-total"),
    volume: $("#volume"),
    mute: $("#btn-mute"),
    count: $("#player-count"),
  },
};

const TYPE_LABEL = { album: "Album", ep: "EP", single: "Single" };

const HEART_PATH = "M12 20.3 4.7 13a4.6 4.6 0 0 1 6.5-6.5l.8.8.8-.8A4.6 4.6 0 0 1 19.3 13Z";

function heartIcon(filled) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART_PATH}" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}
const FILTERS = [
  { id: "all", label: "Everything" },
  { id: "album", label: "Albums" },
  { id: "ep", label: "EPs" },
  { id: "single", label: "Singles" },
];

const state = {
  query: "",
  seeking: false,
  authMode: "signin",
  lastRouteKey: "",
  users: new Map(),
  usersLoading: new Set(),
  publicPlaylists: new Map(),
};
let railKey = "";
let tintUrl = "";
let pageTintUrl = "";

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function typeLabel(type) {
  return TYPE_LABEL[type] || "Release";
}

function coverUrl(release) {
  return media.urlFor(release.cover);
}

function coverMarkup(release, extraClass = "") {
  const src = coverUrl(release);
  if (!src) {
    return `<div class="cover cover--blank ${extraClass}" aria-hidden="true">${icons.tree}</div>`;
  }
  return `<img class="cover ${extraClass}" src="${esc(src)}" alt="${esc(release.title)} cover" loading="lazy" decoding="async">`;
}

function yearOf(release) {
  if (release.year) return release.year;
  if (release.released_on) {
    const parsed = new Date(release.released_on);
    if (!Number.isNaN(parsed.getTime())) return parsed.getFullYear();
  }
  return null;
}

function totalTracks() {
  return store.releases.reduce((sum, release) => sum + release.tracks.length, 0);
}

/** The day a release came out, not the day it was added to the catalogue. */
function releaseSortDate(release) {
  const released = Date.parse(release.released_on || "");
  if (!Number.isNaN(released)) return released;
  if (release.year) return Date.parse(`${release.year}-01-01`);
  return Date.parse(release.created_at || "") || 0;
}

function newestFirst(releases) {
  return [...releases].sort((a, b) => releaseSortDate(b) - releaseSortDate(a));
}

/** Cover art for a playlist: the first song, or a 2x2 grid once it has four. */
function playlistCover(tracks, extraClass = "") {
  const covers = (tracks || [])
    .map((track) => track?.cover)
    .filter(Boolean)
    .slice(0, 4)
    .map((cover) => media.urlFor(cover));
  if (!covers.length) {
    return `<div class="cover cover--blank ${extraClass}" aria-hidden="true">${icons.disc}</div>`;
  }
  if (covers.length >= 4) {
    return `<div class="cover-mosaic ${extraClass}" aria-hidden="true">${covers
      .map((src) => `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`)
      .join("")}</div>`;
  }
  return `<img class="cover ${extraClass}" src="${esc(covers[0])}" alt="" loading="lazy" decoding="async">`;
}

/* ------------------------------------------------------------------ */
/* markup                                                             */
/* ------------------------------------------------------------------ */

function safeUrl(url) {
  const value = String(url || "").trim();
  return /^(https?:\/\/|mailto:)/i.test(value) ? value : "";
}

function portraitUrl(artist) {
  if (artist.image) return media.urlFor(artist.image);
  const first = artist.releases[0];
  return first ? coverUrl(first) : "";
}

function artistPortrait(artist, className = "") {
  const src = portraitUrl(artist);
  if (!src) return `<span class="artist-portrait artist-portrait--blank ${className}" aria-hidden="true">${icons.tree}</span>`;
  return `<img class="artist-portrait ${className}" src="${esc(src)}" alt="${esc(artist.name)}" loading="lazy" decoding="async" />`;
}

function bannerUrl(artist) {
  return artist.banner ? media.urlFor(artist.banner) : "";
}

function artistChip(artist) {
  return `
    <a class="artist-chip" href="#/artist/${encodeURIComponent(artist.id)}">
      <span class="artist-chip__art">${artistPortrait(artist)}</span>
      <strong>${esc(artist.name)}</strong>
      <span>${artist.releases.length} ${artist.releases.length === 1 ? "release" : "releases"}</span>
    </a>`;
}

function cardMarkup(release) {
  return `
    <article class="card" data-open="${esc(release.id)}">
      <div class="card__art">
        ${coverMarkup(release)}
        <button class="card__play" data-play-release="${esc(release.id)}" aria-label="Play ${esc(release.title)}">
          ${icons.play}
        </button>
      </div>
      <div class="card__body">
        <a class="card__title" href="#/release/${encodeURIComponent(release.id)}">${esc(release.title)}</a>
        <p class="card__meta">${typeLabel(release.type)}${yearOf(release) ? ` · ${yearOf(release)}` : ""} · ${fmtCount(store.totalFor(release))} ${store.totalFor(release) === 1 ? "stream" : "streams"}</p>
      </div>
    </article>`;
}

function rowCardMarkup(release) {
  return `
    <article class="row-card" data-open="${esc(release.id)}">
      <div class="row-card__art">${coverMarkup(release)}</div>
      <a class="row-card__main" href="#/release/${encodeURIComponent(release.id)}">
        <strong>${esc(release.title)}</strong>
        <span>${typeLabel(release.type)}${yearOf(release) ? ` · ${yearOf(release)}` : ""} · ${release.tracks.length} ${release.tracks.length === 1 ? "track" : "tracks"}</span>
      </a>
      <span class="row-card__plays">${fmtFull(store.totalFor(release))} ${store.totalFor(release) === 1 ? "stream" : "streams"}</span>
      <button class="icon-btn row-card__play" data-play-release="${esc(release.id)}" aria-label="Play ${esc(release.title)}">
        ${icons.play}
      </button>
    </article>`;
}

function artistAnchor(name, cls) {
  const id = slugify(name || "");
  const label = esc(name || "");
  if (!id) return label;
  return `<a class="${cls}" href="#/artist/${encodeURIComponent(id)}">${label}</a>`;
}

function artistLink(name) {
  const id = slugify(name || "");
  if (!id) return "";
  return `<a class="track__sub" href="#/artist/${encodeURIComponent(id)}">${esc(name)}</a>`;
}

function playControl() {
  return `<span class="track__play" aria-hidden="true"><span class="icon-play">${icons.play}</span><span class="icon-pause">${icons.pause}</span></span>`;
}

/** Liked Songs + playlist controls shown on hover for a track row. */
function trackActions(release, track, index) {
  const liked = account.isLiked(release.id, track.path);
  return `
        <span class="track__actions">
          <button class="track__act ${liked ? "is-on" : ""}" type="button"
                  data-like-track data-release="${esc(release.id)}" data-track-index="${index}"
                  aria-label="${liked ? "Remove from" : "Add to"} Liked Songs" title="Liked Songs">${heartIcon(liked)}</button>
          <button class="track__act" type="button" data-add-track data-release="${esc(release.id)}" data-track-index="${index}"
                  aria-label="Add ${esc(track.title)} to a playlist" title="Add to playlist">+</button>
        </span>`;
}

function trackMarkup(release, track, index) {
  const plays = store.streamsFor(release.id, track.path);
  return `
    <div class="track" role="button" tabindex="0"
         data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
         aria-label="Play ${esc(track.title)}">
      <span class="track__index"><span class="track__num">${index + 1}</span><span class="track__icon">${playControl()}</span></span>
      <span class="track__title">${esc(track.title)}${artistLink(release.artist)}</span>
      <span class="track__plays" data-plays-release="${esc(release.id)}" data-plays-track="${esc(track.path)}">${fmtFull(plays)}</span>
      <span class="track__time">
        ${trackActions(release, track, index)}
        <span data-duration-for="${esc(track.path)}">—:—</span>
      </span>
    </div>`;
}

function topTrackMarkup(entry, rank) {
  const { release, track, index, plays } = entry;
  return `
    <div class="track track--top" role="button" tabindex="0"
         data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
         aria-label="Play ${esc(track.title)}">
      <span class="track__rank">${String(rank + 1).padStart(2, "0")}</span>
      <span class="track__thumb">${coverMarkup(release)}</span>
      <span class="track__title">${esc(track.title)}${artistLink(release.artist)}</span>
      <span class="track__plays">${fmtFull(plays)}</span>
      <span class="track__time">
        ${trackActions(release, track, index)}
        <span data-duration-for="${esc(track.path)}">—:—</span>
      </span>
    </div>`;
}

function heroMarkup(release) {
  const src = coverUrl(release);
  return `
    <section class="hero">
      ${src ? `<div class="hero__wash" aria-hidden="true"><img src="${esc(src)}" alt=""></div>` : ""}
      <div class="hero__grid">
        <div class="hero__art">${coverMarkup(release)}</div>
        <div class="hero__text">
          <span class="eyebrow">${icons.spark} New ${typeLabel(release.type).toLowerCase()}</span>
          <h1>${esc(release.title)}</h1>
          <p class="hero__meta">
            <span><a class="meta-link" href="#/artist/${encodeURIComponent(slugify(release.artist))}">${esc(release.artist)}</a></span>
            ${yearOf(release) ? `<span>${yearOf(release)}</span>` : ""}
            <span>${release.tracks.length} ${release.tracks.length === 1 ? "track" : "tracks"}</span>
            <span>${fmtFull(store.totalFor(release))} streams</span>
          </p>
          ${release.description ? `<p class="hero__desc">${esc(release.description)}</p>` : ""}
          <div class="hero__actions">
            <button class="btn btn--lime" data-play-release="${esc(release.id)}">${icons.play}<span>Play</span></button>
            <a class="btn btn--ghost" href="#/release/${encodeURIComponent(release.id)}">Open release</a>
          </div>
        </div>
      </div>
    </section>`;
}

function renderHome() {
  if (store.error) return errorState();
  if (!store.releases.length) return emptyState();

  const byDate = newestFirst(store.releases);
  const featured = byDate[0];
  const top = store.topTracks(5).filter((entry) => entry.plays > 0);
  const recent = byDate.slice(0, 8);
  const shortForm = byDate.filter((release) => release.type !== "album").slice(0, 6);

  return `
    ${heroMarkup(featured)}
    <section class="metrics">
      <div class="metric"><span>Releases</span><strong>${store.releases.length}</strong></div>
      <div class="metric"><span>Tracks</span><strong>${totalTracks()}</strong></div>
      <div class="metric"><span>Streams worldwide</span><strong data-global-plays>${fmtFull(store.totalAll())}</strong></div>
    </section>

    <section class="section">
      <div class="section__head">
        <h2>Fresh from the forest</h2>
        <a href="#/library">See everything</a>
      </div>
      <div class="grid">${recent.map(cardMarkup).join("")}</div>
    </section>

    ${top.length ? `
    <section class="section">
      <div class="section__head">
        <h2>Most streamed</h2>
        <span class="section__meta">All time · every listener</span>
      </div>
      <div class="tracklist tracklist--top">
        ${top.map(topTrackMarkup).join("")}
      </div>
    </section>` : ""}

    ${shortForm.length ? `
    <section class="section">
      <div class="section__head">
        <h2>Singles &amp; EPs</h2>
        <a href="#/library?type=single">More singles</a>
      </div>
      <div class="grid">${shortForm.map(cardMarkup).join("")}</div>
    </section>` : ""}

    <footer class="page-foot">
      <span>${esc(CONFIG.siteName)} — music served straight from GitHub${media.configured ? ` (${esc(media.slug)})` : ""}</span>
      <span>Streams are counted once per play and saved globally.</span>
    </footer>`;
}

function renderRelease(id) {
  const release = store.release(id);
  if (store.error) return errorState();
  if (!release) return missingState();

  const total = store.totalFor(release);
  const src = coverUrl(release);
  const siblings = store.releases
    .filter((row) => row.artist === release.artist && row.id !== release.id)
    .sort((a, b) => store.totalFor(b) - store.totalFor(a))
    .slice(0, 6);

  return `
    <article class="release">
      <header class="release__head">
        ${src ? `<div class="hero__wash" aria-hidden="true"><img src="${esc(src)}" alt=""></div>` : ""}
        <div class="release__grid">
          <div class="release__art">${coverMarkup(release, "cover--hero")}</div>
          <div class="release__info">
            <span class="eyebrow">${typeLabel(release.type)}${yearOf(release) ? ` · ${yearOf(release)}` : ""}</span>
            <h1 class="release__title">${esc(release.title)}</h1>
            <p class="release__meta">
              <span><a class="meta-link" href="#/artist/${encodeURIComponent(slugify(release.artist))}">${esc(release.artist)}</a></span>
              <span>${release.tracks.length} ${release.tracks.length === 1 ? "track" : "tracks"}</span>
              <span data-release-plays="${esc(release.id)}">${fmtFull(total)} streams</span>
            </p>
            ${release.genres.length
              ? `<div class="genre-tags">${release.genres
                  .map((id) => `<a class="genre-tag" href="#/library?genre=${encodeURIComponent(id)}">${esc(store.genreName(id))}</a>`)
                  .join("")}</div>`
              : ""}
            ${release.description ? `<p class="release__desc">${esc(release.description)}</p>` : ""}
            <div class="release__actions">
              <button class="btn btn--lime" data-play-release="${esc(release.id)}">${icons.play}<span>Play</span></button>
              <button class="btn btn--ghost" data-shuffle-release="${esc(release.id)}">${icons.shuffle}<span>Shuffle</span></button>
              <button class="btn btn--ghost" type="button" data-share-release="${esc(release.id)}">${shareIcon}<span>Share</span></button>
            </div>
          </div>
        </div>
      </header>

      <div class="tracklist">
        <div class="tracklist__head">
          <span>#</span><span>Title</span><span class="ta-r">Streams</span><span class="ta-r">Time</span>
        </div>
        ${release.tracks.length
          ? release.tracks.map((track, index) => trackMarkup(release, track, index)).join("")
          : `<p class="tracklist__empty">No tracks in this release yet.</p>`}
      </div>

      <footer class="release__foot">
        <span>${release.released_on ? `Released ${fmtDate(release.released_on)}` : yearOf(release) ? `${yearOf(release)}` : ""}</span>
        <span>Streams are counted once per play after ${CONFIG.streamAfterSeconds} seconds.</span>
      </footer>

      ${siblings.length ? `
        <section class="section">
          <div class="section__head">
            <h2>Popular from ${esc(release.artist)}</h2>
            <a href="#/artist/${encodeURIComponent(slugify(release.artist))}">Artist page</a>
          </div>
          <div class="grid">${siblings.map(cardMarkup).join("")}</div>
        </section>` : ""}
    </article>`;
}

function renderArtists() {
  const artists = store.artistEntries();
  if (!artists.length) {
    return `
      <div class="empty">
        <div class="empty__art">${icons.tree}</div>
        <h1>No artists yet</h1>
        <p>Artist pages appear automatically once a release is published.</p>
      </div>`;
  }

  return `
    <header class="page-head">
      <span class="eyebrow">Artists</span>
      <h1>The people behind the music</h1>
      <p>${artists.length} ${artists.length === 1 ? "artist" : "artists"} · every release in one place.</p>
    </header>
    <div class="artist-grid">
      ${artists.map((artist) => `
        <a class="artist-card" href="#/artist/${encodeURIComponent(artist.id)}">
          <span class="artist-card__portrait">${artistPortrait(artist)}</span>
          <strong>${esc(artist.name)}</strong>
          <span>${artist.releases.length} ${artist.releases.length === 1 ? "release" : "releases"} · ${fmtCount(store.totalForArtist(artist))} streams</span>
        </a>`).join("")}
    </div>`;
}

function renderArtist(slug) {
  const artist = store.artistFor(slug);
  if (!artist) return missingState();

  const releases = artist.releases;
  const totalTracks = releases.reduce((sum, release) => sum + release.tracks.length, 0);
  const totalPlays = store.totalForArtist(artist);
  const portrait = portraitUrl(artist);
  const banner = bannerUrl(artist);
  const bannerColor = hexColor(artist.banner_color);
  const weeklyStreams = store.weeklyStreamsForArtist(artist);
  const links = artist.links.map((link) => ({ ...link, url: safeUrl(link.url) })).filter((link) => link.url);
  const viewParam = getRoute().params.get("view") || "popular";
  const view = ["popular", "albums", "singles"].includes(viewParam) ? viewParam : "popular";
  const popularRows = store.popularTracksForArtist(artist, 10);
  const byPopularity = [...releases].sort((a, b) => store.totalFor(b) - store.totalFor(a));
  const visibleReleases = view === "albums"
    ? releases.filter((release) => release.type === "album")
    : view === "singles"
      ? releases.filter((release) => release.type !== "album")
      : byPopularity;

  return `
    <article class="artist">
      <header class="release__head artist__head">
        ${banner
          ? `<div class="artist__banner" aria-hidden="true"><img src="${esc(banner)}" alt=""></div>`
          : bannerColor
            ? `<div class="artist__banner artist__banner--solid" style="background:${bannerColor}" aria-hidden="true"></div>`
            : portrait
              ? `<div class="hero__wash" aria-hidden="true"><img src="${esc(portrait)}" alt=""></div>`
              : ""}
        <div class="artist__grid">
          <div class="artist__portrait">${artistPortrait(artist)}</div>
          <div class="artist__info">
            <span class="eyebrow">Artist profile</span>
            <h1 class="artist__name">${esc(artist.name)}</h1>
            <p class="release__meta">
              <span>${releases.length} ${releases.length === 1 ? "release" : "releases"}</span>
              <span>${totalTracks} ${totalTracks === 1 ? "track" : "tracks"}</span>
              <span>${fmtFull(totalPlays)} streams</span>
              <span>${fmtFull(weeklyStreams)} weekly streams</span>
            </p>
            ${artist.bio ? `<p class="release__desc">${esc(artist.bio)}</p>` : ""}
            ${artist.verified
              ? `<span class="verified-badge">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.4 14.6 4l3.1-.2.9 3 2.5 1.9-1.2 2.9 1.2 2.9-2.5 1.9-.9 3-3.1-.2L12 21.6 9.4 20l-3.1.2-.9-3-2.5-1.9 1.2-2.9L2.9 8.7l2.5-1.9.9-3 3.1.2Z" fill="currentColor"/><path d="m8.2 12.1 2.6 2.6 5-5.2" fill="none" stroke="#0a100c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                  Verified by pineMusic
                </span>`
              : ""}
            <div class="artist__actions">
              ${releases.length ? `<button class="btn btn--lime" data-play-release="${esc(releases[0].id)}">${icons.play}<span>Play</span></button>` : ""}
              ${links.map((link) => `<a class="btn btn--ghost" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.label)} ${icons.external}</a>`).join("")}
              <button class="btn btn--ghost" type="button" data-share-artist="${esc(artist.id)}">${shareIcon}<span>Share</span></button>
            </div>
          </div>
        </div>
      </header>

      <section class="section">
        <div class="section__head"><h2>Popular</h2><span class="section__meta">Rolling 7 days, then all-time</span></div>
        ${popularRows.length
          ? `<div class="tracklist tracklist--top">${popularRows.map(artistPopularRow).join("")}</div>`
          : `<p class="empty-inline">No streams yet. Tracks are ranked as people listen.</p>`}
      </section>

      <section class="section">
        <div class="section__head">
          <h2>Releases</h2>
          <span class="section__meta">${view === "popular" ? "Most played first" : view === "albums" ? "Albums" : "Singles and EPs"}</span>
        </div>
        <div class="pills artist-tabs">
          <a class="pill ${view === "popular" ? "is-active" : ""}" href="#/artist/${encodeURIComponent(artist.id)}?view=popular">Popular releases</a>
          <a class="pill ${view === "albums" ? "is-active" : ""}" href="#/artist/${encodeURIComponent(artist.id)}?view=albums">Albums</a>
          <a class="pill ${view === "singles" ? "is-active" : ""}" href="#/artist/${encodeURIComponent(artist.id)}?view=singles">Singles and EPs</a>
        </div>
        ${visibleReleases.length
          ? `<div class="grid">${visibleReleases.map(cardMarkup).join("")}</div>`
          : `<p class="empty-inline">Nothing here yet.</p>`}
      </section>

    </article>`;
}

function artistPopularRow(entry, rank) {
  const { release, track, index, metric, weekly } = entry;
  return `
    <div class="track track--top" role="button" tabindex="0"
         data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
         aria-label="Play ${esc(track.title)}">
      <span class="track__rank">${String(rank + 1).padStart(2, "0")}</span>
      <span class="track__thumb">${coverMarkup(release)}</span>
      <span class="track__title">${esc(track.title)}${artistLink(release.artist)}</span>
      <span class="track__plays">${fmtFull(metric)}</span>
      <span class="track__time">
        ${trackActions(release, track, index)}
        <span data-duration-for="${esc(track.path)}">—:—</span>
      </span>
    </div>`;
}

function renderLibrary() {
  const route = getRoute();
  const requested = route.params.get("type") || "all";
  const genre = route.params.get("genre") || "";
  const filter = FILTERS.some((item) => item.id === requested) ? requested : "all";
  let releases = filter === "all" ? store.releases : store.releases.filter((release) => release.type === filter);
  if (genre) releases = releases.filter((release) => release.genres.includes(genre));

  return `
    <header class="page-head">
      <span class="eyebrow">${genre ? "Genre" : "Library"}</span>
      <h1>${genre ? esc(store.genreName(genre)) : "Everything, in one place"}</h1>
      <p>Full releases, EPs and one-off singles — every stream counted the same way.</p>
    </header>

    <div class="pills">
      ${FILTERS.map((item) => `
        <a class="pill ${filter === item.id ? "is-active" : ""}" href="#/library?type=${item.id}">${item.label}</a>
      `).join("")}
      <span class="pills__count">${releases.length} ${releases.length === 1 ? "release" : "releases"}</span>
    </div>

    ${releases.length
      ? `<div class="rows">${releases.map(rowCardMarkup).join("")}</div>`
      : `<p class="empty-inline">Nothing here yet.</p>`}

    <footer class="page-foot">
      <span>${store.releases.length} releases · ${totalTracks()} tracks · ${fmtFull(store.totalAll())} streams</span>
    </footer>`;
}

function renderSearch() {
  const query = state.query.trim();
  if (!query) {
    return `
      <header class="page-head">
        <span class="eyebrow">Search</span>
        <h1>Find a release or a track</h1>
        <p>Type in the field above. Titles, artists, years and types all match.</p>
      </header>
      <div class="search-hints">
        ${store.releases.slice(0, 4).map((release) => `
          <button class="search-hint" data-search-suggest="${esc(release.title)}">
            ${icons.search}<span>${esc(release.title)}</span>
          </button>
        `).join("")}
      </div>`;
  }

  const needle = query.toLowerCase();
  const releases = store.releases.filter((release) =>
    `${release.title} ${release.artist} ${typeLabel(release.type)} ${yearOf(release) || ""}`
      .toLowerCase()
      .includes(needle),
  );

  const trackHits = [];
  for (const release of store.releases) {
    release.tracks.forEach((track, index) => {
      if (track.title.toLowerCase().includes(needle)) trackHits.push({ release, track, index });
    });
  }

  const artistHits = store.artistEntries().filter((artist) => artist.name.toLowerCase().includes(needle));

  return `
    <header class="page-head">
      <span class="eyebrow">Search</span>
      <h1>“${esc(query)}”</h1>
      <p>${releases.length} ${releases.length === 1 ? "release" : "releases"} · ${trackHits.length} ${trackHits.length === 1 ? "track" : "tracks"}</p>
    </header>

    ${artistHits.length ? `
      <section class="section">
        <div class="section__head"><h2>Artists</h2></div>
        <div class="artist-grid">${artistHits.map((artist) => `
          <a class="artist-card" href="#/artist/${encodeURIComponent(artist.id)}">
            <span class="artist-card__portrait">${artistPortrait(artist)}</span>
            <strong>${esc(artist.name)}</strong>
            <span>${artist.releases.length} ${artist.releases.length === 1 ? "release" : "releases"}${artist.verified ? " · Verified" : ""}</span>
          </a>`).join("")}</div>
      </section>` : ""}

    ${releases.length ? `<div class="grid">${releases.map(cardMarkup).join("")}</div>` : ""}

    ${trackHits.length ? `
      <section class="section">
        <div class="section__head"><h2>Tracks</h2></div>
        <div class="tracklist tracklist--flush">
          ${trackHits.map(({ release, track, index }) => `
            <div class="track track--thumb" role="button" tabindex="0"
                 data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
                 aria-label="Play ${esc(track.title)}">
              <span class="track__thumb">${coverMarkup(release)}</span>
              <span class="track__title">${esc(track.title)}${artistLink(release.artist)}</span>
              <span class="track__plays">${fmtFull(store.streamsFor(release.id, track.path))}</span>
              <span class="track__time" data-duration-for="${esc(track.path)}">—:—</span>
            </div>`).join("")}
        </div>
      </section>` : ""}

    ${!releases.length && !trackHits.length ? `
      <div class="empty">
        <div class="empty__art">${icons.search}</div>
        <h2>Nothing matched “${esc(query)}”</h2>
        <p>Try a shorter word, an artist name or a year.</p>
      </div>` : ""}`;
}

function emptyState() {
  return `
    <div class="empty">
      <div class="empty__art">${icons.tree}</div>
      <h1>The forest is quiet</h1>
      <p>No releases have been published yet. Check back soon.</p>
      ${store.demo ? `<p class="empty__hint">Add your Supabase URL, anon key and media repository to <code>js/config.js</code> to go live.</p>` : ""}
    </div>`;
}

function missingState() {
  return `
    <div class="empty">
      <div class="empty__art">${icons.disc}</div>
      <h1>Release not found</h1>
      <p>It may have been renamed or removed.</p>
      <a class="btn btn--ghost" href="#/">Back to home</a>
    </div>`;
}

function errorState() {
  return `
    <div class="notice notice--error">
      <div>
        <strong>Couldn't load the catalogue</strong>
        <p>${esc(store.error)}</p>
      </div>
      <button class="btn btn--ghost" data-retry>Try again</button>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* account, playlists                                                 */
/* ------------------------------------------------------------------ */

function authMarkup() {
  const signup = state.authMode === "signup";
  return `
    <header class="page-head">
      <span class="eyebrow">Your account</span>
      <h1>${signup ? "Create a free account" : "Sign in to pineMusic"}</h1>
      <p>Listener accounts build playlists. Publishing music stays with the master login.</p>
    </header>
    <section class="auth-card">
      <div class="pills">
        <button class="pill ${signup ? "" : "is-active"}" type="button" data-auth-mode="signin">Sign in</button>
        <button class="pill ${signup ? "is-active" : ""}" type="button" data-auth-mode="signup">Create account</button>
      </div>
      <form class="auth-form" id="auth-form">
        <label>Email <input type="email" name="email" autocomplete="email" required /></label>
        <label>Password <input type="password" name="password" minlength="6" autocomplete="${signup ? "new-password" : "current-password"}" required /></label>
        ${signup ? `<label>Username <input type="text" name="username" minlength="4" maxlength="19" pattern="[A-Za-z0-9_]{4,19}" autocomplete="username" placeholder="pine_listener" required /></label>` : ""}
        <button class="btn btn--lime" type="submit">${signup ? "Create account" : "Sign in"}</button>
        <p class="hint" id="auth-hint">${signup ? "At least 6 characters for the password. 4–19 characters for the username: letters, numbers and underscore. Your profile is public, your email is not." : ""}</p>
      </form>
    </section>`;
}

function playlistCard(playlist) {
  const tracks = account.tracksFor(playlist.id);
  return `
    <article class="playlist-card">
      <a class="playlist-card__art" href="#/playlist/${encodeURIComponent(playlist.id)}">
        ${playlistCover(tracks)}
      </a>
      <div class="playlist-card__body">
        <a href="#/playlist/${encodeURIComponent(playlist.id)}"><strong>${esc(playlist.title)}</strong></a>
        <span>${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}${playlist.is_public ? " · Public" : ""}</span>
      </div>
      ${playlist.is_liked ? "" : `<button class="icon-btn" type="button" data-delete-playlist="${esc(playlist.id)}" aria-label="Delete ${esc(playlist.title)}">${icons.close}</button>`}
    </article>`;
}

function accountMarkup() {
  const username = account.username;
  return `
    <header class="page-head">
      <span class="eyebrow">Your account</span>
      <h1>${username ? `@${esc(username)}` : esc(account.email)}</h1>
      <p>
        ${username
          ? `<a class="meta-link" href="#/u/${encodeURIComponent(username)}">View your public profile</a> · public playlists show there.`
          : "Listener account · choose a username to get a public profile."}
      </p>
    </header>
    <section class="section">
      <div class="section__head"><h2>Your playlists</h2><button class="ghost-btn" type="button" data-sign-out>Sign out</button></div>
      <p class="hint">Open a playlist to make it public. Anyone with the link can then play it, and it appears on your profile.</p>
      <form class="playlist-new" data-new-playlist>
        <input name="title" placeholder="New playlist name" aria-label="New playlist name" maxlength="80" />
        <button class="btn btn--lime" type="submit">${icons.plus} Create</button>
      </form>
      ${account.playlists.length
        ? `<div class="playlist-grid">${account.playlists.map(playlistCard).join("")}</div>`
        : `<p class="empty-inline">No playlists yet. Create one above, then use + on any track.</p>`}
    </section>`;
}

function renderPlaylist(id) {
  const own = account.signedIn ? account.playlist(id) : null;
  return own ? playlistMarkup(own) : publicPlaylistMarkup(id);
}

function playlistMissing() {
  return `
    <div class="empty">
      <div class="empty__art">${icons.disc}</div>
      <h1>Playlist not found</h1>
      <p>It may have been deleted, or its owner has not shared it.</p>
      <a class="btn btn--ghost" href="#/">Back to home</a>
    </div>`;
}

/** The owner's view: make it public, remove tracks, delete it. */
function playlistMarkup(playlist) {
  const id = playlist.id;
  const tracks = account.tracksFor(id);
  return `
    <article class="release playlist-page">
      <header class="release__head">
        <div class="release__grid">
          <div class="release__art">${playlistCover(tracks)}</div>
          <div class="release__info">
            <span class="eyebrow">Playlist</span>
            <h1 class="release__title">${esc(playlist.title)}</h1>
            <p class="release__meta">
              <span>${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}</span>
              <span>${playlist.is_liked ? "Private to you" : playlist.is_public ? "Public" : "Private to you"}</span>
              ${account.username ? `<span><a class="meta-link" href="#/u/${encodeURIComponent(account.username)}">@${esc(account.username)}</a></span>` : ""}
            </p>
            <div class="release__actions">
              ${tracks.length ? `<button class="btn btn--lime" data-play-playlist="${esc(id)}">${icons.play}<span>Play</span></button>` : ""}
              ${playlist.is_liked ? "" : `<button class="btn btn--ghost" type="button" data-toggle-public="${esc(id)}">${playlist.is_public ? "Make private" : "Make public"}</button>`}
              ${playlist.is_liked ? "" : `<button class="btn btn--ghost" type="button" data-delete-playlist="${esc(id)}">Delete playlist</button>`}
            </div>
          </div>
        </div>
      </header>

      <div class="tracklist">
        <div class="tracklist__head"><span>#</span><span>Title</span><span class="ta-r">Streams</span><span class="ta-r">Time</span></div>
        ${tracks.length
          ? tracks.map((track, index) => `
            <div class="track" role="button" tabindex="0" data-play-playlist-track="${esc(id)}" data-track-index="${index}" aria-label="Play ${esc(track.title)}">
              <span class="track__index"><span class="track__num">${index + 1}</span><span class="track__icon">${playControl()}</span></span>
              <span class="track__title">${esc(track.title)}${artistLink(track.artist)}</span>
              <span class="track__plays"></span>
              <span class="track__time">
                <span data-duration-for="${esc(track.track_path)}">—:—</span>
                <span class="track__actions"><button class="track__act track__act--remove" type="button" data-remove-playlist-track="${esc(track.id)}" data-playlist="${esc(id)}"
                        aria-label="Remove ${esc(track.title)}" title="Remove from playlist">×</button></span>
              </span>
            </div>`).join("")
          : `<p class="tracklist__empty">Nothing here yet. Use + on any track to add it.</p>`}
      </div>
    </article>`;
}

function playlistLoading() {
  return `
    <div class="empty">
      <div class="empty__art">${icons.disc}</div>
      <h1>Loading playlist…</h1>
    </div>`;
}

/** A playlist someone else made public: read-only, no owner controls. */
function publicPlaylistMarkup(id) {
  const cached = state.publicPlaylists.get(id);
  if (!cached || cached.loading) {
    loadPublicPlaylist(id);
    return playlistLoading();
  }
  if (cached.error || !cached.playlist) return playlistMissing();
  const { playlist, tracks } = cached;
  return `
    <article class="release playlist-page">
      <header class="release__head">
        <div class="release__grid">
          <div class="release__art">${playlistCover(tracks)}</div>
          <div class="release__info">
            <span class="eyebrow">Public playlist</span>
            <h1 class="release__title">${esc(playlist.title)}</h1>
            <p class="release__meta">
              <span>${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}</span>
              ${playlist.profile ? `<span><a class="meta-link" href="#/u/${encodeURIComponent(playlist.profile.username)}">@${esc(playlist.profile.username)}</a></span>` : ""}
            </p>
            <div class="release__actions">
              ${tracks.length ? `<button class="btn btn--lime" data-play-playlist="${esc(playlist.id)}">${icons.play}<span>Play</span></button>` : ""}
            </div>
          </div>
        </div>
      </header>
      <div class="tracklist">
        <div class="tracklist__head"><span>#</span><span>Title</span><span class="ta-r">Streams</span><span class="ta-r">Time</span></div>
        ${tracks.length
          ? tracks.map((track, index) => `
            <div class="track" role="button" tabindex="0" data-play-playlist-track="${esc(playlist.id)}" data-track-index="${index}" aria-label="Play ${esc(track.title)}">
              <span class="track__index"><span class="track__num">${index + 1}</span><span class="track__icon">${playControl()}</span></span>
              <span class="track__title">${esc(track.title)}${artistLink(track.artist)}</span>
              <span class="track__plays"></span>
              <span class="track__time" data-duration-for="${esc(track.track_path)}">—:—</span>
            </div>`).join("")
          : `<p class="tracklist__empty">This playlist is empty.</p>`}
      </div>
    </article>`;
}

async function loadPublicPlaylist(id) {
  if (state.publicPlaylists.get(id)?.loading) return;
  state.publicPlaylists.set(id, { loading: true });
  try {
    const playlist = await db.getPlaylist(id);
    if (!playlist) {
      state.publicPlaylists.set(id, { error: true });
    } else {
      const [tracks, profile] = await Promise.all([
        db.listPlaylistTracks(id).catch(() => []),
        db.getProfileById(playlist.user_id).catch(() => null),
      ]);
      state.publicPlaylists.set(id, { playlist: { ...playlist, profile }, tracks });
    }
  } catch (error) {
    state.publicPlaylists.set(id, { error: error.message });
  }
  const route = getRoute();
  if (route.segments[0] === "playlist" && route.segments[1] === id) render();
}

/* public listener profiles */

function renderUser(username) {
  const key = String(username || "").toLowerCase();
  const cached = state.users.get(key);
  if (!cached) {
    loadUser(key);
    return `
      <div class="empty">
        <div class="empty__art">${icons.disc}</div>
        <h1>Loading profile…</h1>
      </div>`;
  }
  if (cached.error) {
    return `
      <div class="empty">
        <div class="empty__art">${icons.disc}</div>
        <h1>Profile not found</h1>
        <p>${esc(cached.error)}</p>
        <a class="btn btn--ghost" href="#/">Back to home</a>
      </div>`;
  }
  const { profile, playlists } = cached;
  const mine = Boolean(account.profile && account.profile.user_id === profile.user_id);
  return `
    <header class="page-head">
      <span class="eyebrow">Profile</span>
      <h1>@${esc(profile.username)}</h1>
      <p>${playlists.length} public ${playlists.length === 1 ? "playlist" : "playlists"}${mine ? " · that's you" : ""}</p>
    </header>
    <section class="section">
      <div class="section__head">
        <h2>Public playlists</h2>
        ${mine ? `<a class="ghost-btn" href="#/account">Your playlists</a>` : ""}
      </div>
      ${playlists.length
        ? `<div class="playlist-grid">${playlists.map((playlist) => publicPlaylistCard(playlist, profile)).join("")}</div>`
        : `<p class="empty-inline">Nothing shared yet.</p>`}
    </section>`;
}

function publicPlaylistCard(playlist, profile) {
  return `
    <article class="playlist-card">
      <a class="playlist-card__art" href="#/playlist/${encodeURIComponent(playlist.id)}">${playlistCover(playlist.tracks)}</a>
      <div class="playlist-card__body">
        <a href="#/playlist/${encodeURIComponent(playlist.id)}"><strong>${esc(playlist.title)}</strong></a>
        <a class="track__sub" href="#/u/${encodeURIComponent(profile.username)}">@${esc(profile.username)}</a>
      </div>
    </article>`;
}

async function loadUser(name) {
  if (state.users.has(name) || state.usersLoading.has(name)) return;
  state.usersLoading.add(name);
  try {
    const profile = await db.getProfileByName(name);
    if (!profile) {
      state.users.set(name, { error: "No listener has that username." });
    } else {
      const playlists = await db.publicPlaylists(profile.user_id).catch(() => []);
      await Promise.all(
        playlists.map((playlist) =>
          db
            .listPlaylistTracks(playlist.id)
            .then((tracks) => {
              playlist.tracks = tracks;
            })
            .catch(() => {}),
        ),
      );
      state.users.set(name, { profile, playlists });
    }
  } catch (error) {
    state.users.set(name, { error: error.message });
  } finally {
    state.usersLoading.delete(name);
    const route = getRoute();
    if (route.segments[0] === "u" && String(route.segments[1] || "").toLowerCase() === name) render();
  }
}

function playPlaylist(id, startIndex = 0) {
  const own = account.signedIn ? account.playlist(id) : null;
  const external = state.publicPlaylists.get(id);
  const playlist = own || external?.playlist;
  const tracks = own ? account.tracksFor(id) : external?.tracks || [];
  if (!playlist || !tracks.length) return;
  const items = tracks.map((track) => ({
    path: track.track_path,
    title: track.title,
    url: media.urlFor(track.track_path),
    releaseId: track.release_id || "",
    releaseTitle: playlist.title,
    artist: track.artist,
    cover: media.urlFor(track.cover),
    visual: "",
  }));
  player.setQueue(items, startIndex);
}

function openPlaylistPicker(track) {
  if (!account.signedIn) {
    toast("Sign in to add tracks to a playlist.", "error");
    location.hash = "#/account";
    return;
  }
  closePlaylistPicker();

  const overlay = document.createElement("div");
  overlay.className = "picker-modal";
  overlay.dataset.picker = "playlist";
  overlay.innerHTML = `
    <div class="picker-modal__panel" role="dialog" aria-modal="true" aria-label="Add to playlist">
      <div class="picker-modal__head">
        <strong>Add to playlist</strong>
        <button class="icon-btn" type="button" data-close-picker aria-label="Close">${icons.close}</button>
      </div>
      <p class="picker-modal__track">${esc(track.title)} · ${esc(track.artist)}</p>
      <div class="picker-modal__list">
        ${account.playlists.length
          ? account.playlists.map((playlist) => `
              <button class="picker-modal__row" type="button" data-pick-playlist="${esc(playlist.id)}">
                <span>${esc(playlist.title)}</span><em>${account.tracksFor(playlist.id).length} tracks</em>
              </button>`).join("")
          : `<p class="hint">No playlists yet — create one below.</p>`}
      </div>
      <form class="picker-modal__new" data-new-playlist-inline>
        <input name="title" placeholder="New playlist name" aria-label="New playlist name" maxlength="80" />
        <button class="btn btn--lime" type="submit">Create</button>
      </form>
    </div>`;
  document.body.append(overlay);

  overlay.addEventListener("click", async (event) => {
    if (event.target === overlay || event.target.closest("[data-close-picker]")) {
      closePlaylistPicker();
      return;
    }
    const pick = event.target.closest("[data-pick-playlist]");
    if (!pick) return;
    const playlist = account.playlist(pick.dataset.pickPlaylist);
    pick.disabled = true;
    try {
      await account.addTrack(pick.dataset.pickPlaylist, track);
      toast(`Added to ${playlist?.title || "playlist"}`, "ok");
      closePlaylistPicker();
    } catch (error) {
      pick.disabled = false;
      toast(error.message, "error");
    }
  });

  overlay.querySelector("[data-new-playlist-inline]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = event.currentTarget.querySelector("input");
    const title = input.value.trim();
    if (!title) return;
    try {
      const playlist = await account.createPlaylist(title);
      await account.addTrack(playlist.id, track);
      toast(`Added to ${playlist.title}`, "ok");
      closePlaylistPicker();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function closePlaylistPicker() {
  document.querySelector("[data-picker='playlist']")?.remove();
}

function syncAccount() {
  const pill = $("#account-pill");
  if (pill) {
    pill.textContent = account.signedIn
      ? account.username
        ? `@${account.username}`
        : account.email.split("@")[0] || "Account"
      : "Sign in";
    pill.classList.toggle("is-in", account.signedIn);
    pill.title = account.signedIn ? account.email : "Sign in or create a free account";
  }

  const node = refs.sidebarAccount;
  if (!node) return;

  if (!account.signedIn) {
    node.innerHTML = `
      <a class="account-signin" href="#/account">
        <strong>Sign in</strong>
        <span>Free account · build playlists</span>
      </a>`;
    return;
  }

  const liked = account.likedPlaylist();
  const custom = account.playlists.filter((playlist) => !playlist.is_liked);
  node.innerHTML = `
    <div class="account-head">
      <strong>${esc(account.username ? `@${account.username}` : account.email)}</strong>
      <button type="button" class="account-signout" data-sign-out>Sign out</button>
    </div>
    ${account.username ? `<a class="account-profile" href="#/u/${encodeURIComponent(account.username)}">Public profile</a>` : ""}
    <div class="account-playlists">
      ${liked
        ? `<a class="account-liked" href="#/playlist/${encodeURIComponent(liked.id)}">${heartIcon(true)}<span>Liked Songs</span><em>${account.tracksFor(liked.id).length}</em></a>`
        : ""}
      ${custom.map((playlist) => `<a href="#/playlist/${encodeURIComponent(playlist.id)}">${esc(playlist.title)}<em>${account.tracksFor(playlist.id).length}</em></a>`).join("")}
      ${!liked && !custom.length ? `<span class="account-empty">No playlists yet</span>` : ""}
    </div>
    <a class="account-new" href="#/account">+ New playlist</a>`;

  syncUsernameGate();
}

/** Existing accounts without a username cannot use the site until they pick one. */
function syncUsernameGate() {
  const existing = $("#username-gate");
  if (!account.needsUsername) {
    existing?.remove();
    return;
  }
  if (existing) return;

  const overlay = document.createElement("div");
  overlay.className = "gate";
  overlay.id = "username-gate";
  overlay.innerHTML = `
    <form class="gate__card" data-username-form>
      <span class="eyebrow">One more step</span>
      <h2>Pick your username</h2>
      <p>Every listener gets a public profile. Your username is how people find it, and no two listeners can share one. 4–19 characters: letters, numbers and underscore.</p>
      <input name="username" minlength="4" maxlength="19" pattern="[A-Za-z0-9_]{4,19}" placeholder="username" autocomplete="username" autofocus required />
      <p class="form-error" id="username-error" hidden></p>
      <button class="btn btn--lime" type="submit">Save username</button>
      <button class="account-signout" type="button" data-sign-out>Sign out instead</button>
    </form>`;
  document.body.append(overlay);
  overlay.querySelector("input")?.focus();
}

async function applyPageTint(url) {
  const root = document.documentElement;
  if (!url) {
    pageTintUrl = "";
    root.style.removeProperty("--page-tint");
    return;
  }
  if (url === pageTintUrl) return;
  pageTintUrl = url;
  const colors = await averageColors(url);
  if (url !== pageTintUrl) return;
  root.style.setProperty("--page-tint", colors ? colors.deep : "transparent");
}

let tintLayer = 0;

/** Crossfade the rail tint between songs using two stacked layers. */
async function applyTint(url) {
  const layers = $$(".now-rail [data-rail-tint]");
  if (!layers.length) return;

  if (!url) {
    tintUrl = "";
    layers.forEach((layer) => layer.classList.remove("is-on"));
    return;
  }
  if (url === tintUrl) return;
  tintUrl = url;

  const colors = await averageColors(url);
  if (url !== tintUrl) return;

  const deep = colors ? colors.deep : "rgba(19, 29, 21, 0.72)";
  const base = colors ? colors.base : "rgba(30, 47, 33, 0.55)";
  const glow = colors ? colors.glow : "rgba(45, 70, 48, 0.42)";
  const next = layers[(tintLayer + 1) % layers.length];
  // The artwork covers the top of the rail, so the colour has to land lower.
  next.style.background = `linear-gradient(180deg, ${deep} 0%, ${deep} 42%, ${base} 68%, ${glow} 100%)`;
  next.classList.add("is-on");
  layers[tintLayer % layers.length].classList.remove("is-on");
  tintLayer = (tintLayer + 1) % layers.length;
}

/* ------------------------------------------------------------------ */
/* routing                                                            */
/* ------------------------------------------------------------------ */

function getRoute() {
  const raw = location.hash.replace(/^#/, "");
  const [path, queryString] = raw.split("?");
  let segments = [];
  try {
    segments = path.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  } catch {
    segments = path.split("/").filter(Boolean);
  }
  return { segments, params: new URLSearchParams(queryString || "") };
}

function render() {
  const route = getRoute();
  const [head, param] = route.segments;

  if (head !== "search" && state.query) {
    state.query = "";
    if (document.activeElement !== refs.search) refs.search.value = "";
  }

  if (head === "artists") {
    location.replace("#/search");
    return;
  }

  let html;
  if (!head) html = renderHome();
  else if (head === "release") html = renderRelease(param);
  else if (head === "artist") html = renderArtist(param);
  else if (head === "library") html = renderLibrary();
  else if (head === "search") html = renderSearch();
  else if (head === "account") html = account.signedIn ? accountMarkup() : authMarkup();
  else if (head === "playlist") html = renderPlaylist(param);
  else if (head === "u") html = renderUser(param);
  else html = missingState();

  // Filter pills keep the same page; only a real page change snaps back to the top.
  const routeKey = `${head || ""}/${param || ""}`;
  const scroll = refs.view.scrollTop;
  refs.view.innerHTML = html;
  refs.view.scrollTop = routeKey === state.lastRouteKey ? scroll : 0;
  state.lastRouteKey = routeKey;

  document.title = documentTitle(route);
  syncChrome(route);
  syncStreams();
  hydrateDurations();
  syncPlayer();

  const tintSource = (() => {
    if (route.segments[0] !== "release") return "";
    const release = store.release(route.segments[1]);
    return release ? coverUrl(release) : "";
  })();
  applyPageTint(tintSource);
}

function documentTitle(route) {
  const [head, param] = route.segments;
  if (head === "release" && param) {
    const release = store.release(param);
    if (release) return `${release.title} · ${CONFIG.siteName}`;
  }
  if (head === "artist" && param) {
    const artist = store.artistFor(param);
    if (artist) return `${artist.name} · ${CONFIG.siteName}`;
  }
  if (head === "library") return `Library · ${CONFIG.siteName}`;
  if (head === "search") return `Search · ${CONFIG.siteName}`;
  if (head === "account") return `Your account · ${CONFIG.siteName}`;
  if (head === "playlist") {
    const playlist = account.playlist(param);
    if (playlist) return `${playlist.title} · ${CONFIG.siteName}`;
    return `Playlist · ${CONFIG.siteName}`;
  }
  if (head === "u" && param) return `@${param} · ${CONFIG.siteName}`;
  return `${CONFIG.siteName} — music from the pines`;
}

function syncChrome(route) {
  const head = route.segments[0] || "home";
  const section = head === "artist" ? "artists" : head;
  $$("[data-nav]").forEach((link) => {
    link.classList.toggle("is-active", link.dataset.nav === section);
  });

  if (refs.search && document.activeElement !== refs.search) {
    refs.search.value = state.query;
  }

  syncAccount();

  refs.demoPill.hidden = !store.demo;
  const dismissDemo = sessionStorage.getItem("pinemusic.demo.dismissed") === "1";
  refs.demoBanner.hidden = !store.demo || dismissDemo;
  refs.view.classList.toggle("view--banner", store.demo && !dismissDemo);
}

function syncStreams() {
  const total = fmtFull(store.totalAll());
  if (refs.globalPlays) refs.globalPlays.textContent = total;
  if (refs.globalPlaysTop) refs.globalPlaysTop.textContent = total;
  $$("[data-global-plays]").forEach((node) => {
    node.textContent = total;
  });
  $$("[data-plays-release]").forEach((node) => {
    const release = store.release(node.dataset.playsRelease);
    if (!release) return;
    if (node.dataset.playsTrack) {
      node.textContent = fmtFull(store.streamsFor(release.id, node.dataset.playsTrack));
    }
  });
  $$("[data-release-plays]").forEach((node) => {
    const release = store.release(node.dataset.releasePlays);
    if (release) node.textContent = `${fmtFull(store.totalFor(release))} streams`;
  });
}

function hydrateDurations() {
  $$("[data-duration-for]").forEach((node) => {
    const path = node.dataset.durationFor;
    const known = durationFor(path);
    if (known) {
      node.textContent = fmtDuration(known);
    } else {
      node.textContent = "—:—";
      queueDuration(path, media.urlFor(path));
    }
  });
}

/* ------------------------------------------------------------------ */
/* playback                                                           */
/* ------------------------------------------------------------------ */

function playRelease(releaseId, startIndex = 0) {
  const release = store.release(releaseId);
  if (!release) return;
  if (!release.tracks.length) {
    toast("This release has no tracks yet.", "error");
    return;
  }
  const items = release.tracks.map((track) => ({
    path: track.path,
    title: track.title,
    url: media.urlFor(track.path),
    releaseId: release.id,
    releaseTitle: release.title,
    artist: release.artist,
    cover: coverUrl(release),
    visual: media.urlFor(release.visual),
  }));
  player.setQueue(items, startIndex);
}

function shuffleRelease(releaseId) {
  const release = store.release(releaseId);
  if (!release?.tracks.length) return;
  player.shuffle = true;
  playRelease(releaseId, Math.floor(Math.random() * release.tracks.length));
  toast("Shuffle on", "ok");
}

const shareIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m15.7 6.2-7.3 4.5"/><path d="m8.4 13.3 7.3 4.5"/></svg>`;

/** Share a page link with the OS sheet, or copy it to the clipboard. */
async function shareLink(path, title) {
  const url = `${location.origin}${location.pathname}${path}`;
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied", "ok");
  } catch {
    window.prompt("Copy this link", url);
  }
}

async function handleCount(item) {
  if (!item.releaseId) return;
  try {
    await store.countStream(item.releaseId, item.path);
  } catch {
    toast("Couldn't save that stream. Check your Supabase setup.", "error");
  }
}

function syncPlayer() {
  const item = player.current;
  const r = refs.player;

  if (item) {
    r.title.textContent = item.title;
    r.title.href = `#/release/${encodeURIComponent(item.releaseId)}`;
    r.artist.innerHTML = `${artistAnchor(item.artist, "player__artist-link")} · ${esc(item.releaseTitle)}`;
    r.art.innerHTML = item.cover
      ? `<img src="${esc(item.cover)}" alt="" decoding="async">`
      : `<span class="player__placeholder">${icons.tree}</span>`;
  } else {
    r.title.textContent = "Nothing playing";
    r.title.removeAttribute("href");
    r.artist.textContent = "Pick a track to start";
    r.art.innerHTML = `<span class="player__placeholder">${icons.tree}</span>`;
  }

  r.play.innerHTML = player.playing ? icons.pause : icons.play;
  r.play.setAttribute("aria-label", player.playing ? "Pause" : "Play");
  r.play.classList.toggle("is-loading", player.loading);

  r.shuffle.classList.toggle("is-active", player.shuffle);
  r.repeat.classList.toggle("is-active", player.repeat !== "off");
  r.repeat.innerHTML = player.repeat === "one" ? icons.repeatOne : icons.repeat;

  const duration = player.duration;
  if (!state.seeking) {
    r.seek.value = duration ? String(Math.round((player.currentTime / duration) * 1000)) : "0";
  }
  r.seek.style.setProperty("--range-fill", `${Math.max(0, Math.min(100, Number(r.seek.value) / 10))}%`);
  r.current.textContent = player.currentTime > 0 ? fmtDuration(player.currentTime) : "0:00";
  r.total.textContent = duration ? fmtDuration(duration) : "0:00";

  r.volume.value = String(Math.round((player.audio.muted ? 0 : player.audio.volume) * 100));
  r.volume.style.setProperty("--range-fill", `${Math.max(0, Math.min(100, Number(r.volume.value)))}%`);
  r.mute.innerHTML = player.audio.muted || player.audio.volume === 0 ? icons.mute : icons.volume;
  r.mute.setAttribute("aria-label", player.audio.muted ? "Unmute" : "Mute");

  r.count.textContent = item ? `${fmtCount(store.streamsFor(item.releaseId, item.path))} streams` : "";
  const liked = Boolean(item?.releaseId && account.isLiked(item.releaseId, item.path));
  $$("[data-like-current]").forEach((button) => {
    button.innerHTML = heartIcon(liked);
    button.classList.toggle("is-on", liked);
    button.disabled = !item;
  });
  $$("[data-add-current]").forEach((button) => {
    button.disabled = !item;
  });
  $$("[data-share-current]").forEach((button) => {
    button.disabled = !item;
  });
  document.body.classList.toggle("is-playing", player.playing);
  syncRail(item);

  $$(".track").forEach((row) => {
    const active = Boolean(
      item && row.dataset.trackKey === item.path && row.dataset.playRelease === item.releaseId,
    );
    row.classList.toggle("is-playing", active);
  });
}

function syncRail(item) {
  if (!refs.now.media) return;
  document.body.classList.toggle("has-rail", Boolean(item));

  if (!item) {
    railKey = "";
    refs.now.media.innerHTML = `<span class="now-rail__fallback">${icons.tree}</span>`;
    if (refs.now.artistLink) refs.now.artistLink.hidden = true;
    if (refs.now.week) refs.now.week.hidden = true;
    applyTint("");
    return;
  }

  const key = `${item.path}::${item.visual || ""}`;
  if (key !== railKey) {
    railKey = key;
    const visual = item.visual || item.cover || "";
    if (!visual) {
      refs.now.media.innerHTML = `<span class="now-rail__fallback">${icons.tree}</span>`;
    } else if (isVideoPath(visual)) {
      refs.now.media.innerHTML = `<video src="${esc(visual)}" muted loop autoplay playsinline></video>`;
    } else {
      refs.now.media.innerHTML = `<img src="${esc(visual)}" alt="${esc(item.releaseTitle)} visual" />`;
    }
    applyTint(visual);
  }

  refs.now.title.textContent = item.title;
  refs.now.meta.textContent = item.releaseTitle || "";

  const artist = store.artistFor(slugify(item.artist || ""));
  const artistName = artist?.name || item.artist || "";
  if (refs.now.artistLink) {
    refs.now.artistLink.hidden = !artistName;
    if (artistName) {
      refs.now.artistLink.href = `#/artist/${encodeURIComponent(artist?.id || slugify(artistName))}`;
      refs.now.artistName.textContent = artistName;
      const src = artist ? portraitUrl(artist) : "";
      refs.now.artistArt.hidden = !src;
      if (src) refs.now.artistArt.src = src;
      refs.now.artistMonogram.hidden = Boolean(src);
      refs.now.artistMonogram.textContent = artistName.slice(0, 1).toUpperCase();
      const week = artist ? store.weeklyStreamsForArtist(artist) : null;
      if (refs.now.week) {
        refs.now.week.hidden = week === null;
        refs.now.week.textContent = week === null ? "" : `${fmtFull(week)} weekly streams`;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* events                                                             */
/* ------------------------------------------------------------------ */

function bindEvents() {
  window.addEventListener("hashchange", render);

  refs.view.addEventListener("click", (event) => {
    if (event.target.closest("[data-retry]")) {
      store.load().then(render);
      return;
    }
    if (event.target.closest(".track__sub")) return;

    const shareRelease = event.target.closest("[data-share-release]");
    if (shareRelease) {
      const release = store.release(shareRelease.dataset.shareRelease);
      if (release) shareLink(`#/release/${encodeURIComponent(release.id)}`, `${release.title} · ${release.artist}`);
      return;
    }
    const shareArtist = event.target.closest("[data-share-artist]");
    if (shareArtist) {
      const artist = store.artistFor(shareArtist.dataset.shareArtist);
      if (artist) shareLink(`#/artist/${encodeURIComponent(artist.id)}`, artist.name);
      return;
    }

    const likeTrack = event.target.closest("[data-like-track]");
    if (likeTrack) {
      if (!account.signedIn) {
        toast("Sign in to save songs to Liked Songs.", "error");
        location.hash = "#/account";
        return;
      }
      const release = store.release(likeTrack.dataset.release);
      const track = release?.tracks[Number(likeTrack.dataset.trackIndex || 0)];
      if (release && track) {
        account
          .toggleLike({
            path: track.path,
            title: track.title,
            artist: release.artist,
            releaseId: release.id,
            cover: store.demo ? "" : coverUrl(release),
          })
          .then((added) => {
            toast(added ? "Added to Liked Songs" : "Removed from Liked Songs", "ok");
            render();
          })
          .catch((error) => toast(error.message, "error"));
      }
      return;
    }
    const addTrack = event.target.closest("[data-add-track]");
    if (addTrack) {
      const release = store.release(addTrack.dataset.release);
      const track = release?.tracks[Number(addTrack.dataset.trackIndex || 0)];
      if (release && track) {
        openPlaylistPicker({
          path: track.path,
          title: track.title,
          artist: release.artist,
          releaseId: release.id,
          cover: store.demo ? "" : coverUrl(release),
        });
      }
      return;
    }
    const pickPlaylist = event.target.closest("[data-play-playlist]");
    if (pickPlaylist) {
      playPlaylist(pickPlaylist.dataset.playPlaylist);
      return;
    }
    const pickPlaylistTrack = event.target.closest("[data-play-playlist-track]");
    if (pickPlaylistTrack) {
      playPlaylist(pickPlaylistTrack.dataset.playPlaylistTrack, Number(pickPlaylistTrack.dataset.trackIndex || 0));
      return;
    }
    const removeTrack = event.target.closest("[data-remove-playlist-track]");
    if (removeTrack) {
      event.stopPropagation();
      account
        .removeTrack(removeTrack.dataset.removePlaylistTrack, removeTrack.dataset.playlist)
        .then(() => render())
        .catch((error) => toast(error.message, "error"));
      return;
    }
    const togglePublic = event.target.closest("[data-toggle-public]");
    if (togglePublic) {
      const id = togglePublic.dataset.togglePublic;
      const playlist = account.playlist(id);
      if (!playlist) return;
      togglePublic.disabled = true;
      account
        .setPublic(id, !playlist.is_public)
        .then((isPublic) => {
          state.publicPlaylists.clear();
          state.users.clear();
          toast(isPublic ? "Playlist is public" : "Playlist is private", "ok");
          render();
        })
        .catch((error) => {
          togglePublic.disabled = false;
          toast(error.message, "error");
        });
      return;
    }
    const deletePlaylist = event.target.closest("[data-delete-playlist]");
    if (deletePlaylist) {
      if (!confirm("Delete this playlist? The music stays in the catalogue.")) return;
      account
        .deletePlaylist(deletePlaylist.dataset.deletePlaylist)
        .then(() => {
          toast("Playlist deleted", "ok");
          if (getRoute().segments[0] === "playlist") location.hash = "#/account";
          else render();
        })
        .catch((error) => toast(error.message, "error"));
      return;
    }
    const authMode = event.target.closest("[data-auth-mode]");
    if (authMode) {
      state.authMode = authMode.dataset.authMode;
      render();
      return;
    }
    const play = event.target.closest("[data-play-release]");
    if (play) {
      playRelease(play.dataset.playRelease, Number(play.dataset.trackIndex || 0));
      return;
    }
    const shuffle = event.target.closest("[data-shuffle-release]");
    if (shuffle) {
      shuffleRelease(shuffle.dataset.shuffleRelease);
      return;
    }
    const suggest = event.target.closest("[data-search-suggest]");
    if (suggest) {
      refs.search.value = suggest.dataset.searchSuggest;
      state.query = suggest.dataset.searchSuggest;
      location.hash = "#/search";
      render();
      return;
    }
    const open = event.target.closest("[data-open]");
    if (open) {
      location.hash = `#/release/${encodeURIComponent(open.dataset.open)}`;
    }
  });

  refs.view.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const row = event.target.closest("[data-play-release]");
    if (!row || !row.classList.contains("track")) return;
    event.preventDefault();
    playRelease(row.dataset.playRelease, Number(row.dataset.trackIndex || 0));
  });

  refs.search.addEventListener(
    "input",
    debounce(() => {
      state.query = refs.search.value;
      const route = getRoute();
      const onSearch = route.segments[0] === "search";
      if (state.query.trim() && !onSearch) location.hash = "#/search";
      else if (!state.query.trim() && onSearch) location.hash = "#/";
      else render();
    }, 140),
  );

  document.addEventListener("keydown", (event) => {
    const tag = event.target.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA" || event.target.isContentEditable;
    if (event.key === " " && !typing) {
      event.preventDefault();
      player.toggle();
    }
    if (event.key === "/" && !typing) {
      event.preventDefault();
      refs.search.focus();
    }
  });

  refs.player.play.addEventListener("click", () => player.toggle());
  refs.player.prev.addEventListener("click", () => player.prev());
  refs.player.next.addEventListener("click", () => player.next());
  refs.player.shuffle.addEventListener("click", () => player.toggleShuffle());
  refs.player.repeat.addEventListener("click", () => player.cycleRepeat());
  refs.player.mute.addEventListener("click", () => player.toggleMute());

  refs.player.seek.addEventListener("input", (event) => {
    state.seeking = true;
    player.seek(Number(event.target.value) / 1000);
    clearTimeout(refs.player.seek._timer);
    refs.player.seek._timer = setTimeout(() => {
      state.seeking = false;
    }, 700);
  });

  refs.player.volume.addEventListener("input", (event) => {
    player.setVolume(Number(event.target.value) / 100);
  });

  refs.now.media?.addEventListener("click", () => player.toggle());

  $("#go-back")?.addEventListener("click", () => history.back());
  $("#go-fwd")?.addEventListener("click", () => history.forward());

  $("#btn-menu")?.addEventListener("click", () => document.body.classList.toggle("menu-open"));
  $("#backdrop")?.addEventListener("click", () => document.body.classList.remove("menu-open"));
  $$("[data-nav]").forEach((link) =>
    link.addEventListener("click", () => document.body.classList.remove("menu-open")),
  );

  refs.demoBanner.addEventListener("click", (event) => {
    if (!event.target.closest("[data-dismiss-demo]")) return;
    sessionStorage.setItem("pinemusic.demo.dismissed", "1");
    refs.demoBanner.hidden = true;
    refs.view.classList.remove("view--banner");
  });

  document.addEventListener("error", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || !target.classList.contains("cover")) return;
    const placeholder = document.createElement("div");
    placeholder.className = `${target.className} cover--blank`;
    placeholder.setAttribute("aria-hidden", "true");
    placeholder.innerHTML = icons.tree;
    target.replaceWith(placeholder);
  }, true);

  onDuration((path, seconds) => {
    $$("[data-duration-for]").forEach((node) => {
      if (node.dataset.durationFor === path) node.textContent = fmtDuration(seconds);
    });
  });

  refs.view.addEventListener("submit", async (event) => {
    const form = event.target;

    if (form.id === "auth-form") {
      event.preventDefault();
      const data = new FormData(form);
      const email = String(data.get("email") || "").trim();
      const password = String(data.get("password") || "");
      const username = String(data.get("username") || "").trim();
      const hint = $("#auth-hint");
      const button = form.querySelector("button[type='submit']");
      if (hint) hint.textContent = "";
      if (state.authMode === "signup" && !/^[A-Za-z0-9_]{4,19}$/.test(username)) {
        if (hint) hint.textContent = "Usernames are 4–19 characters: letters, numbers and underscore.";
        return;
      }
      if (button) button.disabled = true;
      try {
        if (state.authMode === "signup") {
          // Kept so a confirmed-by-email account claims it on first sign-in.
          saveStorage(localStorage, "pinemusic.pending.username", username);
          const result = await account.signUp(email, password);
          if (result?.needsConfirmation) {
            if (hint) hint.textContent = "Check your email to confirm the account, then sign in. Your username is waiting for you.";
            if (button) button.disabled = false;
            return;
          }
          await account.chooseUsername(username).catch(() => {});
          toast("Account created", "ok");
        } else {
          await account.signIn(email, password);
          toast("Signed in", "ok");
        }
        state.authMode = "signin";
        render();
      } catch (error) {
        if (hint) hint.textContent = error.message;
        if (button) button.disabled = false;
      }
      return;
    }

    if (form.matches("[data-new-playlist]")) {
      event.preventDefault();
      const input = form.querySelector("input");
      const title = input.value.trim();
      if (!title) return;
      try {
        await account.createPlaylist(title);
        render();
        toast("Playlist created", "ok");
      } catch (error) {
        toast(error.message, "error");
      }
    }
  });

  document.addEventListener("click", async (event) => {
    if (!event.target.closest("[data-sign-out]")) return;
    await account.signOut();
    syncAccount();
    render();
    toast("Signed out", "ok");
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-like-current]")) {
      const item = player.current;
      if (!item) return;
      if (!account.signedIn) {
        toast("Sign in to save songs to Liked Songs.", "error");
        location.hash = "#/account";
        return;
      }
      if (!item.releaseId) {
        toast("Open the release to save this track.", "error");
        return;
      }
      account
        .toggleLike({
          path: item.path,
          title: item.title,
          artist: item.artist,
          releaseId: item.releaseId,
          cover: item.cover,
        })
        .then((added) => {
          toast(added ? "Added to Liked Songs" : "Removed from Liked Songs", "ok");
          syncPlayer();
          render();
        })
        .catch((error) => toast(error.message, "error"));
      return;
    }

    if (event.target.closest("[data-share-current]")) {
      const item = player.current;
      if (!item) return;
      const title = item.artist ? `${item.title} · ${item.artist}` : item.title;
      shareLink(item.releaseId ? `#/release/${encodeURIComponent(item.releaseId)}` : "", title);
      return;
    }

    if (!event.target.closest("[data-add-current]")) return;
    const item = player.current;
    if (!item) return;
    openPlaylistPicker({
      path: item.path,
      title: item.title,
      artist: item.artist,
      releaseId: item.releaseId,
      cover: item.cover,
    });
  });

  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-username-form]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("input[name='username']");
    const errorNode = form.querySelector("#username-error");
    const button = form.querySelector("button[type='submit']");
    if (errorNode) errorNode.hidden = true;
    if (button) button.disabled = true;
    try {
      await account.chooseUsername(input.value);
      toast("Username saved", "ok");
      render();
    } catch (error) {
      if (errorNode) {
        errorNode.textContent = error.message;
        errorNode.hidden = false;
      } else {
        toast(error.message, "error");
      }
      if (button) button.disabled = false;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePlaylistPicker();
  });

  store.subscribe(() => {
    syncStreams();
    syncPlayer();
  });

  account.subscribe(() => {
    syncAccount();
    const head = getRoute().segments[0] || "";
    if (head === "account" || head === "playlist" || head === "u") render();
  });

  player.subscribe(syncPlayer);
}

/* ------------------------------------------------------------------ */
/* boot                                                               */
/* ------------------------------------------------------------------ */

async function boot() {
  await Promise.allSettled([media.ensure(), store.load(), account.init()]);
  if (media.configured && !media.branch) media.branch = "main";
  bindEvents();
  render();
  syncAccount();
  syncDemoBannerCopy();
}

function syncDemoBannerCopy() {
  refs.demoPill.title = "Demo catalogue — streams are stored in this browser";
  if (!store.demo) {
    refs.demoBanner.hidden = true;
    return;
  }
  refs.demoBanner.innerHTML = `
    <span><strong>Demo catalogue.</strong> Streams are saved in this browser and the audio is local. Put your Supabase keys and the link to your separate media repository (the one holding <code>covers/</code> and <code>music/</code>) into <code>js/config.js</code> to go live.</span>
    <button class="banner__close" data-dismiss-demo aria-label="Dismiss">${icons.close}</button>`;
}

boot();
