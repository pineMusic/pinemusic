import { CONFIG } from "./config.js";
import { MediaLibrary, isVideoPath } from "./media.js";
import { Player } from "./player.js";
import { store } from "./store.js";
import { durationFor, onDuration, queueDuration } from "./durations.js";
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
  slugify,
  toast,
} from "./lib.js";

const media = new MediaLibrary();
const player = new Player($("#audio"), { onCount: handleCount });

const refs = {
  view: $("#view"),
  search: $("#search"),
  sidebarRecent: $("#sidebar-recent"),
  globalPlays: $("#global-plays"),
  globalPlaysTop: $("#global-plays-top"),
  demoPill: $("#demo-pill"),
  demoBanner: $("#demo-banner"),
  now: {
    title: $("#now-title"),
    meta: $("#now-meta"),
    plays: $("#now-plays"),
    media: $("#now-media"),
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
const FILTERS = [
  { id: "all", label: "Everything" },
  { id: "album", label: "Albums" },
  { id: "ep", label: "EPs" },
  { id: "single", label: "Singles" },
];

const state = { query: "", seeking: false };
let railKey = "";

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
        <p class="card__meta">${typeLabel(release.type)}${yearOf(release) ? ` · ${yearOf(release)}` : ""} · ${fmtCount(store.totalFor(release))} plays</p>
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
      <span class="row-card__plays">${fmtFull(store.totalFor(release))} streams</span>
      <button class="icon-btn row-card__play" data-play-release="${esc(release.id)}" aria-label="Play ${esc(release.title)}">
        ${icons.play}
      </button>
    </article>`;
}

function trackMarkup(release, track, index) {
  const plays = store.streamsFor(release.id, track.path);
  return `
    <div class="track" role="button" tabindex="0"
         data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
         aria-label="Play ${esc(track.title)}">
      <span class="track__index">
        <span class="track__num">${index + 1}</span>
        <span class="track__icon">${icons.play}</span>
      </span>
      <span class="track__title">${esc(track.title)}<span class="track__inline-plays">${fmtCount(plays)} streams</span></span>
      <span class="track__plays" data-plays-release="${esc(release.id)}" data-plays-track="${esc(track.path)}">${fmtFull(plays)}</span>
      <span class="track__time" data-duration-for="${esc(track.path)}">—:—</span>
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
      <span class="track__title">${esc(track.title)}<span class="track__inline-plays">${esc(release.title)}</span></span>
      <span class="track__plays">${fmtFull(plays)}</span>
      <span class="track__time" data-duration-for="${esc(track.path)}">—:—</span>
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

  const featured = store.releases[0];
  const top = store.topTracks(5).filter((entry) => entry.plays > 0);
  const recent = store.releases.slice(0, 8);
  const shortForm = store.releases.filter((release) => release.type !== "album").slice(0, 6);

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

    ${store.artistEntries().length ? `
    <section class="section">
      <div class="section__head">
        <h2>Artists</h2>
        <a href="#/artists">See all</a>
      </div>
      <div class="artist-row">${store.artistEntries().slice(0, 6).map(artistChip).join("")}</div>
    </section>` : ""}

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
            ${release.description ? `<p class="release__desc">${esc(release.description)}</p>` : ""}
            <div class="release__actions">
              <button class="btn btn--lime" data-play-release="${esc(release.id)}">${icons.play}<span>Play</span></button>
              <button class="btn btn--ghost" data-shuffle-release="${esc(release.id)}">${icons.shuffle}<span>Shuffle</span></button>
            </div>
          </div>
        </div>
      </header>

      <div class="tracklist">
        <div class="tracklist__head">
          <span>#</span><span>Title</span><span class="ta-r">Plays</span><span class="ta-r">Time</span>
        </div>
        ${release.tracks.length
          ? release.tracks.map((track, index) => trackMarkup(release, track, index)).join("")
          : `<p class="tracklist__empty">No tracks in this release yet.</p>`}
      </div>

      <footer class="release__foot">
        <span>${release.released_on ? `Released ${fmtDate(release.released_on)}` : yearOf(release) ? `${yearOf(release)}` : ""}</span>
        <span>Streams are counted once per play after ${CONFIG.streamAfterSeconds} seconds.</span>
      </footer>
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
  const weeklyAverage = store.weeklyAverageForArtist(artist);
  const weekPlays = store.weekTotalForArtist(artist);
  const links = artist.links.map((link) => ({ ...link, url: safeUrl(link.url) })).filter((link) => link.url);
  const topTracks = releases
    .flatMap((release) => release.tracks.map((track, index) => ({ release, track, index, plays: store.streamsFor(release.id, track.path) })))
    .filter((entry) => entry.plays > 0)
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 5);

  return `
    <article class="artist">
      <header class="release__head artist__head">
        ${banner
          ? `<div class="artist__banner" aria-hidden="true"><img src="${esc(banner)}" alt=""></div>`
          : portrait
            ? `<div class="hero__wash" aria-hidden="true"><img src="${esc(portrait)}" alt=""></div>`
            : ""}
        <div class="artist__grid">
          <div class="artist__portrait">${artistPortrait(artist)}</div>
          <div class="artist__info">
            <span class="eyebrow">Artist</span>
            <h1 class="artist__name">${esc(artist.name)}</h1>
            <p class="release__meta">
              <span>${releases.length} ${releases.length === 1 ? "release" : "releases"}</span>
              <span>${totalTracks} ${totalTracks === 1 ? "track" : "tracks"}</span>
              <span>${fmtFull(totalPlays)} streams</span>
            </p>
            ${weeklyAverage !== null
              ? `<div class="artist__stats">
                  <div class="artist-stat">
                    <span>Weekly average</span>
                    <strong>${fmtFull(weeklyAverage)}</strong>
                    <small>streams a day · ${fmtFull(weekPlays)} this week</small>
                  </div>
                </div>`
              : ""}
            ${artist.bio ? `<p class="release__desc">${esc(artist.bio)}</p>` : ""}
            <div class="artist__actions">
              ${releases.length ? `<button class="btn btn--lime" data-play-release="${esc(releases[0].id)}">${icons.play}<span>Play</span></button>` : ""}
              ${links.map((link) => `<a class="btn btn--ghost" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.label)} ${icons.external}</a>`).join("")}
            </div>
          </div>
        </div>
      </header>

      <section class="section">
        <div class="section__head"><h2>Releases</h2></div>
        <div class="grid">${releases.map(cardMarkup).join("")}</div>
      </section>

      ${topTracks.length ? `
      <section class="section">
        <div class="section__head"><h2>Most streamed</h2><span class="section__meta">By ${esc(artist.name)}</span></div>
        <div class="tracklist tracklist--top">
          ${topTracks.map((entry, rank) => topTrackMarkup(entry, rank)).join("")}
        </div>
      </section>` : ""}
    </article>`;
}

function popularTrackMarkup(entry, rank) {
  const { release, track, index, metric, weekly } = entry;
  return `
    <div class="track track--top" role="button" tabindex="0"
         data-play-release="${esc(release.id)}" data-track-index="${index}" data-track-key="${esc(track.path)}"
         aria-label="Play ${esc(track.title)}">
      <span class="track__rank">${String(rank + 1).padStart(2, "0")}</span>
      <span class="track__thumb">${coverMarkup(release)}</span>
      <span class="track__title">${esc(track.title)}<span class="track__inline-plays">${esc(release.title)} · ${esc(release.artist)}</span></span>
      <span class="track__plays">${fmtFull(metric)}<em class="track__scale">${weekly ? "7d" : "all"}</em></span>
      <span class="track__time" data-duration-for="${esc(track.path)}">—:—</span>
    </div>`;
}

function renderPopular() {
  const rows = store.popularTracks(25);
  if (!rows.length) {
    return `
      <div class="empty">
        <div class="empty__art">${icons.tree}</div>
        <h1>Nothing popular yet</h1>
        <p>Play something and it will show up here. Tracks are ranked on the rolling seven-day window.</p>
      </div>`;
  }

  const weeklyCount = rows.filter((row) => row.weekly).length;
  return `
    <header class="page-head">
      <span class="eyebrow">Popular</span>
      <h1>What people are playing</h1>
      <p>Ranked on the rolling seven-day average${weeklyCount < rows.length ? ", with tracks that have not completed a week falling back to all-time streams" : ""}.</p>
    </header>
    <div class="tracklist tracklist--top">${rows.map(popularTrackMarkup).join("")}</div>
    <footer class="page-foot">
      <span>7d = streams in the last seven days · all = all-time streams</span>
    </footer>`;
}

function renderLibrary() {
  const route = getRoute();
  const requested = route.params.get("type") || "all";
  const filter = FILTERS.some((item) => item.id === requested) ? requested : "all";
  const releases = filter === "all" ? store.releases : store.releases.filter((release) => release.type === filter);

  return `
    <header class="page-head">
      <span class="eyebrow">Library</span>
      <h1>Everything, in one place</h1>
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

  return `
    <header class="page-head">
      <span class="eyebrow">Search</span>
      <h1>“${esc(query)}”</h1>
      <p>${releases.length} ${releases.length === 1 ? "release" : "releases"} · ${trackHits.length} ${trackHits.length === 1 ? "track" : "tracks"}</p>
    </header>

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
              <span class="track__title">${esc(track.title)}<span class="track__inline-plays">${esc(release.title)} · ${typeLabel(release.type)}</span></span>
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
      <p>No releases have been published yet. Open the master login, sign in and add your first album, EP or single.</p>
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

  let html;
  if (!head) html = renderHome();
  else if (head === "release") html = renderRelease(param);
  else if (head === "artist") html = renderArtist(param);
  else if (head === "artists") html = renderArtists();
  else if (head === "popular") html = renderPopular();
  else if (head === "library") html = renderLibrary();
  else if (head === "search") html = renderSearch();
  else html = missingState();

  refs.view.innerHTML = html;
  refs.view.scrollTop = 0;

  document.title = documentTitle(route);
  syncChrome(route);
  syncStreams();
  hydrateDurations();
  syncPlayer();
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
  if (head === "artists") return `Artists · ${CONFIG.siteName}`;
  if (head === "popular") return `Popular · ${CONFIG.siteName}`;
  if (head === "library") return `Library · ${CONFIG.siteName}`;
  if (head === "search") return `Search · ${CONFIG.siteName}`;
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

  const recent = store.releases.slice(0, 4);
  refs.sidebarRecent.innerHTML = recent.length
    ? recent.map((release) => `
        <a class="shelf-row" href="#/release/${encodeURIComponent(release.id)}" title="${esc(release.title)}">
          <span class="shelf-row__art">${coverMarkup(release)}</span>
          <span class="shelf-row__text">
            <strong>${esc(release.title)}</strong>
            <span>${typeLabel(release.type)}${yearOf(release) ? ` · ${yearOf(release)}` : ""}</span>
          </span>
        </a>`).join("")
    : `<p class="shelf-empty">Nothing added yet.</p>`;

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

async function handleCount(item) {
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
    r.artist.textContent = `${item.artist} · ${item.releaseTitle}`;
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
  r.current.textContent = player.currentTime > 0 ? fmtDuration(player.currentTime) : "0:00";
  r.total.textContent = duration ? fmtDuration(duration) : "0:00";

  r.volume.value = String(Math.round((player.audio.muted ? 0 : player.audio.volume) * 100));
  r.mute.innerHTML = player.audio.muted || player.audio.volume === 0 ? icons.mute : icons.volume;
  r.mute.setAttribute("aria-label", player.audio.muted ? "Unmute" : "Mute");

  r.count.textContent = item ? `${fmtCount(store.streamsFor(item.releaseId, item.path))} plays` : "";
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
  }

  refs.now.title.textContent = item.title;
  refs.now.meta.textContent = `${item.artist} · ${item.releaseTitle}`;
  refs.now.plays.textContent = fmtCount(store.streamsFor(item.releaseId, item.path));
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

  store.subscribe(() => {
    syncStreams();
    syncPlayer();
  });

  player.subscribe(syncPlayer);
}

/* ------------------------------------------------------------------ */
/* boot                                                               */
/* ------------------------------------------------------------------ */

async function boot() {
  await Promise.allSettled([media.ensure(), store.load()]);
  if (media.configured && !media.branch) media.branch = "main";
  bindEvents();
  render();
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
