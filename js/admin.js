import { CONFIG } from "./config.js";
import { db } from "./db.js";
import { MediaLibrary, isVideoPath, trackTitleFromPath } from "./media.js";
import { normalizeArtist, normalizeRelease } from "./store.js";
import { icons } from "./icons.js";
import {
  $,
  $$,
  esc,
  fmtCount,
  fmtDate,
  fmtFull,
  formatBytes,
  hexColor,
  slugify,
  songKey,
  toast,
} from "./lib.js";

const media = new MediaLibrary();
const state = {
  session: db.getSession(),
  releases: [],
  artists: [],
  editingArtist: null,
  streams: {},
  genres: [],
  settings: { song_sync: {}, song_links: [] },
  view: "releases",
  search: "",
  editing: null,
  loading: false,
};

const TYPE_LABEL = { album: "Album", ep: "EP", single: "Single" };
const typeLabel = (type) => TYPE_LABEL[type] || "Release";

const LOGO = `
  <span class="brand__mark">
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="adminPine" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#dcff8c" />
          <stop offset="1" stop-color="#3fae7c" />
        </linearGradient>
      </defs>
      <path d="M24 4 14.6 17.4h5.2L11 27.6h7.4L8 38.4h32L29.6 27.6H37L26.2 17.4h5.2L24 4Z" fill="url(#adminPine)" />
      <rect x="21.7" y="37.2" width="4.6" height="7" rx="2.1" fill="#3fae7c" />
    </svg>
  </span>`;

/* ------------------------------------------------------------------ */
/* boot                                                               */
/* ------------------------------------------------------------------ */

async function boot() {
  if (!db.configured) {
    renderSetup();
    return;
  }
  const session = await db.ensureSession().catch(() => null);
  state.session = session;
  if (!session) {
    renderLogin();
    return;
  }
  if (db.tokenLevel(session.access_token) !== "aal2") {
    await gateSecondFactor();
    return;
  }
  await enterAdmin();
}

let keepAliveTimer = null;
let keepAliveBound = false;

/** Access tokens last an hour: renew in the background so a long edit never fails to save. */
function startSessionKeepAlive() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = setInterval(renewSession, 4 * 60 * 1000);
  if (!keepAliveBound) {
    keepAliveBound = true;
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) renewSession();
    });
  }
}

function stopSessionKeepAlive() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = null;
}

async function renewSession() {
  const session = await db.ensureSession().catch(() => null);
  if (!session) return;
  state.session = session;
  if (db.tokenLevel(session.access_token) !== "aal2") {
    stopSessionKeepAlive();
    await gateSecondFactor();
  }
}

async function enterAdmin() {
  startSessionKeepAlive();
  media.ensure().catch(() => {});
  try {
    await loadData();
    renderShell();
    return;
  } catch (error) {
    // A stale access token can survive the expiry check above; renew once and retry.
    if (!/jwt|expired|401/i.test(error.message || "")) {
      renderLogin(`Could not load the catalogue: ${error.message}`);
      return;
    }
  }

  const session = await db.refreshSession().catch(() => null);
  state.session = session;
  if (!session) {
    renderLogin("Your session expired. Sign in again to continue.");
    return;
  }
  if (db.tokenLevel(session.access_token) !== "aal2") {
    await gateSecondFactor();
    return;
  }

  try {
    await loadData();
    renderShell();
  } catch (error) {
    renderLogin(`Could not load the catalogue: ${error.message}`);
  }
}

/** Password sessions are aal1. Nothing private is rendered until aal2. */
async function gateSecondFactor() {
  stopSessionKeepAlive();
  renderMfaLoading("Checking two-factor authentication…");
  try {
    const factors = await db.listFactors();
    const verified = factors.find(
      (factor) => factor.status === "verified" && (factor.factor_type === "totp" || factor.type === "totp"),
    );
    if (verified) {
      renderMfaCode(verified);
      return;
    }
    // An abandoned enrollment cannot be verified without its original QR code.
    for (const factor of factors) {
      if (factor.status !== "verified") await db.deleteFactor(factor.id).catch(() => {});
    }
    await startMfaEnrollment();
  } catch (error) {
    renderLogin(`Two-factor check failed: ${error.message}`);
  }
}

async function loadData() {
  const [rows, streamRows, artistRows, settingsRows, genreRows] = await Promise.all([
    db.listReleases(),
    db.listStreams(),
    db.listArtists().catch(() => []),
    db.getSettings().catch(() => ({})),
    db.listGenres().catch(() => []),
  ]);
  state.genres = Array.isArray(genreRows) ? genreRows : [];
  state.releases = rows.map(normalizeRelease);
  state.artists = artistRows.map(normalizeArtist);
  const library = settingsRows?.library || {};
  const syncMap = library.song_sync;
  state.settings = {
    song_sync: syncMap && typeof syncMap === "object" ? { ...syncMap } : {},
    song_links: Array.isArray(library.song_links)
      ? library.song_links
          .filter((link) => link?.id && Array.isArray(link.tracks) && link.tracks.length > 1)
          .map((link) => ({ id: String(link.id), tracks: link.tracks.map(String) }))
      : [],
  };
  state.streams = {};
  for (const row of streamRows) {
    if (!row?.release_id || !row?.track_path) continue;
    state.streams[`${row.release_id}::${row.track_path}`] = Number(row.plays) || 0;
  }
}

function playsFor(releaseId, trackPath) {
  return state.streams[`${releaseId}::${trackPath}`] || 0;
}

const songGroupOf = (release, track) => `${slugify(release.artist)}::${songKey(track.title)}`;

/** False only when this song was switched off in the Stream sync list. */
function songSynced(group) {
  return state.settings.song_sync[group] !== false;
}

/** Every song that sits on more than one release, with those releases. */
function matchingSongs() {
  const groups = new Map();
  for (const release of state.releases) {
    for (const track of release.tracks) {
      const group = songGroupOf(release, track);
      const entry = groups.get(group) || { group, title: track.title, artist: release.artist, releases: [] };
      if (!entry.releases.some((row) => row.id === release.id)) entry.releases.push(release);
      groups.set(group, entry);
    }
  }
  return [...groups.values()]
    .filter((entry) => entry.releases.length > 1)
    .sort((a, b) => a.title.localeCompare(b.title));
}

function totalPlays(release) {
  return release.tracks.reduce((sum, track) => sum + playsFor(release.id, track.path), 0);
}

/** Site-wide total, counting a matched song once unless that song is unsynced. */
function libraryTotal() {
  const seen = new Set();
  let total = 0;
  for (const release of state.releases) {
    for (const track of release.tracks) {
      const group = songGroupOf(release, track);
      if (songSynced(group)) {
        if (seen.has(group)) continue;
        seen.add(group);
      }
      total += playsFor(release.id, track.path);
    }
  }
  return total;
}

/* ------------------------------------------------------------------ */
/* setup + login                                                      */
/* ------------------------------------------------------------------ */

function renderSetup() {
  $("#admin").innerHTML = `
    <div class="setup">
      <a class="brand brand--lg" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
      <span class="eyebrow">Master login</span>
      <h1>One last connection</h1>
      <p>This page needs a Supabase project before it can hold your releases, your password and the global stream counter. Everything here is free-tier friendly.</p>
      <ol class="setup-steps">
        <li>
          <strong>Create a Supabase project</strong>
          Go to supabase.com, create a project, then open the SQL editor.
        </li>
        <li>
          <strong>Run the schema</strong>
          Paste the contents of <code>supabase/schema.sql</code> and run it.
        </li>
        <li>
          <strong>Allow your account</strong>
          In Supabase → Authentication, add a user with your email and password, disable new sign-ups, then run <code>insert into public.admin_emails (email) values ('you@example.com');</code>.
        </li>
        <li>
          <strong>Fill in js/config.js</strong>
          Add your project URL, anon key and the link to the GitHub repository that holds <code>covers/</code> and <code>music/</code>.
        </li>
        <li>
          <strong>Reload this page</strong>
          You will be able to sign in and publish albums, EPs and singles.
        </li>
      </ol>
      <div class="setup-links">
        <a class="ghost-btn" href="https://supabase.com/dashboard" target="_blank" rel="noopener">Open Supabase ${icons.external}</a>
        <a class="ghost-btn" href="../index.html">Back to pineMusic</a>
      </div>
    </div>`;
}

function renderLogin(error = "", email = "") {
  $("#admin").innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <a class="brand brand--lg" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
        <span class="eyebrow">Master login</span>
        <h1>Owner access</h1>
        <p>Sign in with the account allowed to publish releases. Everyone else sees the finished site.</p>
        <form id="login-form" novalidate>
          <label>
            Email
            <input id="login-email" type="email" autocomplete="username" value="${esc(email)}" required />
          </label>
          <label>
            Password
            <input id="login-password" type="password" autocomplete="current-password" required />
          </label>
          ${error ? `<p class="form-error">${esc(error)}</p>` : ""}
          <button class="primary-btn" type="submit" id="login-btn">Sign in</button>
        </form>
        <a class="back-link" href="../index.html">← Back to pineMusic</a>
      </div>
    </div>`;

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = $("#login-email").value.trim();
    const password = $("#login-password").value;
    const button = $("#login-btn");
    if (!email || !password) {
      renderLogin("Enter your email and password.", email);
      return;
    }
    button.disabled = true;
    button.textContent = "Signing in…";
    try {
      state.session = await db.signIn(email, password);
      if (db.tokenLevel(state.session.access_token) === "aal2") await enterAdmin();
      else await gateSecondFactor();
    } catch (signInError) {
      renderLogin(signInError.message, email);
    }
  });
}

/* ------------------------------------------------------------------ */
/* second factor                                                      */
/* ------------------------------------------------------------------ */

function mfaError(message) {
  const node = $("#mfa-error");
  if (!node) return;
  node.hidden = false;
  node.textContent = message;
}

function renderMfaLoading(message) {
  $("#admin").innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <a class="brand brand--lg" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
        <span class="eyebrow">Master login</span>
        <p class="hint">${esc(message)}</p>
      </div>
    </div>`;
}

function bindMfaForm(factor, { onVerified } = {}) {
  $("#mfa-cancel").addEventListener("click", async () => {
    await db.signOut();
    state.session = null;
    renderLogin();
  });

  $("#mfa-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = $("#mfa-code").value.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) {
      mfaError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    const button = $("#mfa-submit");
    button.disabled = true;
    button.textContent = "Verifying…";
    try {
      const challenge = await db.challengeFactor(factor.id);
      const session = await db.verifyFactor(factor.id, challenge.id, code);
      state.session = session?.access_token ? session : db.getSession();
      if (onVerified) await onVerified();
      else await enterAdmin();
    } catch (error) {
      button.disabled = false;
      button.textContent = "Verify";
      mfaError(error.message);
    }
  });

  $("#mfa-code")?.focus();
}

function renderMfaCode(factor) {
  $("#admin").innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <a class="brand brand--lg" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
        <span class="eyebrow">Master login · step 2</span>
        <h1>Enter your code</h1>
        <p>Open your authenticator app for <strong>${esc(state.session?.email || "your account")}</strong> and enter the current 6-digit code.</p>
        <form id="mfa-form">
          <label>
            6-digit code
            <input id="mfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" required />
          </label>
          <p class="form-error" id="mfa-error" hidden></p>
          <button class="primary-btn" type="submit" id="mfa-submit">Verify</button>
        </form>
        <button class="back-link" id="mfa-cancel" type="button">Use a different account</button>
      </div>
    </div>`;
  bindMfaForm(factor);
}

async function startMfaEnrollment() {
  renderMfaLoading("Preparing your authenticator…");
  try {
    const factor = await db.enrollTotp();
    renderMfaEnroll(factor);
  } catch (error) {
    renderLogin(`Could not start two-factor setup: ${error.message}`);
  }
}

function renderMfaEnroll(factor) {
  const qr = factor?.totp?.qr_code || "";
  const secret = factor?.totp?.secret || "";
  let qrMarkup = "";
  if (qr) {
    qrMarkup = qr.trim().startsWith("<svg")
      ? qr
      : `<img src="${esc(qr)}" alt="Two-factor QR code" />`;
  }

  $("#admin").innerHTML = `
    <div class="login-wrap">
      <div class="login-card login-card--wide">
        <a class="brand brand--lg" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
        <span class="eyebrow">Master login · two-factor required</span>
        <h1>Secure this account</h1>
        <p>Nothing can be published until this account verifies a second factor. Scan the code with Google Authenticator, 1Password, Authy or any TOTP app, then enter the 6-digit code it shows.</p>
        <div class="mfa-setup">
          <div class="mfa-qr">${qrMarkup || "<span class=\"hint\">QR code unavailable — use the manual key</span>"}</div>
          <div class="mfa-secret">
            <span class="panel-label">Manual key</span>
            <code>${esc(secret)}</code>
            <p class="hint">Keep this key somewhere safe. If you lose the device, remove the factor in Supabase → Authentication → Users → Multi-factor.</p>
          </div>
        </div>
        <form id="mfa-form">
          <label>
            6-digit code from the app
            <input id="mfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" required />
          </label>
          <p class="form-error" id="mfa-error" hidden></p>
          <button class="primary-btn" type="submit" id="mfa-submit">Enable two-factor</button>
        </form>
        <button class="back-link" id="mfa-cancel" type="button">Use a different account</button>
      </div>
    </div>`;

  bindMfaForm(factor, { onVerified: enterAdmin });
}

/* ------------------------------------------------------------------ */
/* shell                                                              */
/* ------------------------------------------------------------------ */

function renderShell() {
  $("#admin").innerHTML = `
    <header class="abar">
      <a class="brand" href="../index.html">${LOGO}<span class="brand__word">pine<span>Music</span></span></a>
      <span class="admin-badge">Master</span>
      <span class="admin-badge admin-badge--soft">2FA</span>
      <div class="abar__right">
        <input class="abar__search" id="admin-search" type="search" placeholder="Search releases, artists, tracks"
               aria-label="Search the catalogue" value="${esc(state.search)}" />
        <span class="abar__email">${esc(state.session?.email || "")}</span>
        <a class="ghost-btn" href="../index.html" target="_blank" rel="noopener">View site ${icons.external}</a>
        <button class="ghost-btn" id="sign-out">Sign out ${icons.logout}</button>
      </div>
    </header>
    <nav class="tabs" aria-label="Admin sections">
      <button class="tab" data-tab="releases">Releases</button>
      <button class="tab" data-tab="artists">Artists</button>
      <button class="tab" data-tab="streams">Streams</button>
      <button class="tab" data-tab="genres">Genres</button>
    </nav>
    <main class="admin-main" id="panel"></main>`;

  $("#sign-out").addEventListener("click", async () => {
    await db.signOut();
    state.session = null;
    renderLogin();
  });

  $$("[data-tab]").forEach((tab) =>
    tab.addEventListener("click", () => {
      state.view = tab.dataset.tab;
      clearAdminSearch();
      renderPanel();
    }),
  );

  const search = $("#admin-search");
  search?.addEventListener("input", () => {
    state.search = search.value;
    renderPanel();
  });
  search?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    clearAdminSearch();
    renderPanel();
  });

  renderPanel();
}

function renderPanel() {
  const panel = $("#panel");
  if (!panel) return;

  $$("[data-tab]").forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.tab === (state.view === "editor" ? "releases" : state.view));
  });

  const query = state.search.trim();
  if (query) {
    panel.innerHTML = adminSearchMarkup(query);
    bindAdminSearch();
    return;
  }

  if (state.view === "streams") {
    panel.innerHTML = streamsMarkup();
    bindStreams();
    return;
  }
  if (state.view === "genres") {
    panel.innerHTML = genresMarkup();
    bindGenres();
    return;
  }
  if (state.view === "editor") {
    panel.innerHTML = editorMarkup();
    bindEditor();
    return;
  }
  if (state.view === "artists") {
    panel.innerHTML = artistsMarkup();
    bindArtistList();
    return;
  }
  if (state.view === "artist-editor") {
    panel.innerHTML = artistEditorMarkup();
    bindArtistEditor();
    return;
  }

  panel.innerHTML = releasesMarkup();
  bindReleaseList();
}

/* ------------------------------------------------------------------ */
/* search                                                             */
/* ------------------------------------------------------------------ */

function clearAdminSearch() {
  state.search = "";
  const input = $("#admin-search");
  if (input) input.value = "";
}

function adminSearchMarkup(rawQuery) {
  const query = rawQuery.toLowerCase();
  const releases = state.releases.filter((release) =>
    `${release.title} ${release.artist} ${typeLabel(release.type)} ${release.year || ""}`.toLowerCase().includes(query),
  );
  const artists = artistRows().filter((artist) =>
    `${artist.name} ${artist.bio || ""}`.toLowerCase().includes(query),
  );
  const tracks = [];
  for (const release of state.releases) {
    for (const track of release.tracks) {
      if (`${track.title} ${release.title}`.toLowerCase().includes(query)) tracks.push({ release, track });
    }
  }
  const total = releases.length + artists.length + tracks.length;

  return `
    <div class="panel-head">
      <div>
        <h1>Search</h1>
        <p>${total} ${total === 1 ? "match" : "matches"} for “${esc(rawQuery)}” · press Esc to clear</p>
      </div>
    </div>
    ${releases.length
      ? `<section class="search-group"><h2>Releases</h2>${releases.map((release) => `
          <button class="search-row" type="button" data-edit="${esc(release.id)}">
            <span>${esc(release.title)}</span>
            <em>${typeLabel(release.type)}${release.year ? ` · ${release.year}` : ""} · ${fmtFull(totalPlays(release))} streams</em>
          </button>`).join("")}</section>`
      : ""}
    ${artists.length
      ? `<section class="search-group"><h2>Artists</h2>${artists.map((artist) => `
          <button class="search-row" type="button" data-edit-artist="${esc(artist.id)}">
            <span>${esc(artist.name)}</span>
            <em>${artist.releases.length} ${artist.releases.length === 1 ? "release" : "releases"}${artist.saved ? "" : " · no profile"}</em>
          </button>`).join("")}</section>`
      : ""}
    ${tracks.length
      ? `<section class="search-group"><h2>Tracks</h2>${tracks.map(({ release, track }) => `
          <button class="search-row" type="button" data-edit="${esc(release.id)}">
            <span>${esc(track.title)}</span>
            <em>${esc(release.title)}</em>
          </button>`).join("")}</section>`
      : ""}
    ${total ? "" : `<div class="empty-admin"><strong>Nothing matched</strong>Try a title, an artist, a year or a type.</div>`}`;
}

function bindAdminSearch() {
  $$("[data-edit]").forEach((button) =>
    button.addEventListener("click", () => {
      const release = state.releases.find((item) => item.id === button.dataset.edit);
      if (!release) return;
      clearAdminSearch();
      openEditor(release);
    }),
  );

  $$("[data-edit-artist]").forEach((button) =>
    button.addEventListener("click", () => {
      const artist = artistRows().find((row) => row.id === button.dataset.editArtist);
      if (!artist) return;
      clearAdminSearch();
      openArtistEditor(artist);
    }),
  );
}

/* ------------------------------------------------------------------ */
/* release list                                                       */
/* ------------------------------------------------------------------ */

function coverThumb(release) {
  const src = media.urlFor(release.cover);
  if (!src) return `<div class="blank">${icons.tree}</div>`;
  return `<img src="${esc(src)}" alt="" loading="lazy" />`;
}

function releasesMarkup() {
  const releases = [...state.releases].sort((a, b) => totalPlays(b) - totalPlays(a));

  return `
    <div class="panel-head">
      <div>
        <h1>Releases</h1>
        <p>${state.releases.length} ${state.releases.length === 1 ? "release" : "releases"} · covers and audio come from <code>${esc(media.slug || "your media repo")}</code></p>
      </div>
      <div class="panel-head__actions">
        <button class="ghost-btn" id="refresh">${icons.repeat} Refresh</button>
        <button class="primary-btn" id="new-release">${icons.plus} New release</button>
      </div>
    </div>
    ${releases.length
      ? `<div class="rel-list">${releases.map((release) => `
          <article class="rel-row">
            <div class="rel-row__art">${coverThumb(release)}</div>
            <div class="rel-row__main">
              <strong>${esc(release.title)}</strong>
              <span>${typeLabel(release.type)}${release.year ? ` · ${release.year}` : ""} · ${release.tracks.length} ${release.tracks.length === 1 ? "track" : "tracks"}${release.released_on ? ` · ${fmtDate(release.released_on)}` : ""}</span>
            </div>
            <div class="rel-row__plays">${fmtFull(totalPlays(release))}<span>streams</span></div>
            <div class="rel-row__actions">
              <button class="ghost-btn" data-edit="${esc(release.id)}">Edit</button>
              <button class="ghost-btn ghost-btn--danger" data-delete="${esc(release.id)}">Delete</button>
            </div>
          </article>`).join("")}</div>`
      : `<div class="empty-admin"><strong>No releases yet</strong>Create your first album, EP or single — the files stay in your GitHub repo, the catalogue lives here.</div>`}`;
}

function bindReleaseList() {
  $("#new-release")?.addEventListener("click", () => openEditor(null));
  $("#refresh")?.addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    try {
      await loadData();
      renderPanel();
      toast("Catalogue refreshed", "ok");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      event.currentTarget.disabled = false;
    }
  });

  $$("[data-edit]").forEach((button) =>
    button.addEventListener("click", () => {
      const release = state.releases.find((item) => item.id === button.dataset.edit);
      if (release) openEditor(release);
    }),
  );

  $$("[data-delete]").forEach((button) =>
    button.addEventListener("click", async () => {
      const release = state.releases.find((item) => item.id === button.dataset.delete);
      if (!release) return;
      if (!confirm(`Delete "${release.title}"? The audio files stay in your repository.`)) return;
      button.disabled = true;
      try {
        await db.deleteRelease(release.id);
        await loadData();
        renderPanel();
        toast("Release deleted", "ok");
      } catch (error) {
        button.disabled = false;
        toast(error.message, "error");
      }
    }),
  );
}

/* ------------------------------------------------------------------ */
/* editor                                                             */
/* ------------------------------------------------------------------ */

function blankRelease() {
  return {
    id: "",
    title: "",
    artist: CONFIG.artistName,
    type: "single",
    year: new Date().getFullYear(),
    released_on: "",
    cover: "",
    description: "",
    genres: [],
    tracks: [],
  };
}

function openEditor(release) {
  state.editing = release
    ? { ...release, tracks: release.tracks.map((track) => ({ ...track })) }
    : blankRelease();
  state.view = "editor";
  renderPanel();
  window.scrollTo({ top: 0 });
}

function editorMarkup() {
  const release = state.editing;
  const preview = media.urlFor(release.cover);

  return `
    <div class="panel-head">
      <div>
        <h1>${release.id ? "Edit release" : "New release"}</h1>
        <p>${release.id ? `Editing <code>${esc(release.id)}</code>` : "Pick a cover and tracks from your media repository."}</p>
      </div>
      <span class="hint" id="save-hint"></span>
    </div>

    <form class="editor" id="release-form" novalidate>
      <div class="editor__grid">
        <div class="card-panel editor__fields">
          <label>
            Title
            <input name="title" value="${esc(release.title)}" placeholder="Timberline" required />
          </label>
          <div class="field-row">
            <label>
              Type
              <select name="type">
                ${["album", "ep", "single"].map((type) => `<option value="${type}" ${release.type === type ? "selected" : ""}>${typeLabel(type)}</option>`).join("")}
              </select>
            </label>
            <label>
              Year
              <input name="year" type="number" min="1900" max="2100" value="${release.year || ""}" />
            </label>
          </div>
          <div class="field-row">
            <label>
              Artist
              <input name="artist" value="${esc(release.artist)}" />
            </label>
            <label>
              Release date
              <input name="released_on" type="date" value="${esc(release.released_on || "")}" />
            </label>
          </div>
          <label>
            Description
            <textarea name="description" placeholder="A line or two about this release.">${esc(release.description)}</textarea>
          </label>
          <div class="genre-field">
            <span class="panel-label" style="margin:0">Album genres</span>
            <div class="genre-chips" id="album-genres">${genreChips(release.genres || [], "album")}</div>
          </div>
        </div>

        <aside class="card-panel cover-panel">
          <span class="panel-label">Cover</span>
          <div class="cover-preview" id="cover-preview">
            ${preview
              ? `<img src="${esc(preview)}" alt="Cover preview" />`
              : `<div class="cover-preview__blank">${icons.tree}<span>No cover chosen</span></div>`}
          </div>
          <label>
            Cover path or URL
            <input id="cover-input" name="cover" value="${esc(release.cover)}" placeholder="covers/ridge.jpg" />
          </label>
          <button type="button" class="ghost-btn" id="pick-cover">${icons.disc} Choose from covers/</button>
        </aside>
      </div>

      <div class="card-panel">
        <div class="panel-head" style="margin-bottom:12px">
          <div>
            <span class="panel-label" style="margin:0">Now-playing visual</span>
            <p class="hint">Optional image or looping video shown beside the player while this release plays. Videos come from <code>visuals/</code>; any image in <code>covers/</code> works too.</p>
          </div>
        </div>
        <div class="visual-editor">
          <div class="visual-preview" id="visual-preview">${visualPreviewMarkup(release.visual)}</div>
          <div class="visual-fields">
            <label>
              Visual path or URL
              <input id="visual-input" name="visual" value="${esc(release.visual)}" placeholder="visuals/timberline.mp4" />
            </label>
            <div class="visual-actions">
              <button type="button" class="ghost-btn" id="pick-visual">${icons.disc} Choose a visual</button>
              <button type="button" class="ghost-btn" id="clear-visual">Clear</button>
            </div>
            <p class="hint">MP4, WebM, JPG, PNG, WebP or GIF. Leave empty to show the album cover.</p>
          </div>
        </div>
      </div>

      <div class="card-panel">
        <div class="panel-head" style="margin-bottom:10px">
          <div>
            <span class="panel-label" style="margin:0">Tracks</span>
            <p class="hint">Files come from <code>music/</code>. Drag order is album order.</p>
          </div>
          <button type="button" class="ghost-btn" id="pick-tracks">${icons.plus} Add tracks</button>
        </div>
        <ol class="track-editor" id="track-editor"></ol>
      </div>

      <div class="editor__actions">
        <button class="primary-btn" type="submit">${icons.check} Save release</button>
        <button type="button" class="ghost-btn" id="cancel-edit">Cancel</button>
        <span class="hint">Saves to Supabase — files are never uploaded here.</span>
      </div>
    </form>`;
}

function renderTrackEditor() {
  const container = $("#track-editor");
  if (!container) return;
  const tracks = state.editing.tracks;
  container.innerHTML = tracks.length
    ? tracks.map((track, index) => `
        <li class="te-row">
          <span class="te-num">${index + 1}</span>
          <div class="te-fields">
            <input data-title="${index}" value="${esc(track.title)}" aria-label="Track title" />
            <span class="te-path">${esc(track.path)}</span>
            <div class="te-genres">${genreChips(track.genres || [], "track", index)}</div>
          </div>
          <button type="button" class="icon-btn" data-up="${index}" ${index === 0 ? "disabled" : ""} aria-label="Move up">${icons.arrowUp}</button>
          <button type="button" class="icon-btn" data-down="${index}" ${index === tracks.length - 1 ? "disabled" : ""} aria-label="Move down">${icons.arrowDown}</button>
          <button type="button" class="icon-btn icon-btn--danger" data-remove="${index}" aria-label="Remove track">${icons.close}</button>
        </li>`).join("")
    : `<li class="te-empty">No tracks yet. Use “Add tracks” to choose files from the music folder.</li>`;
}

function bindEditor() {
  renderTrackEditor();

  $("#cancel-edit").addEventListener("click", () => {
    state.editing = null;
    state.view = "releases";
    renderPanel();
  });

  $("#cover-input").addEventListener("input", (event) => {
    const src = media.urlFor(event.target.value.trim());
    $("#cover-preview").innerHTML = src
      ? `<img src="${esc(src)}" alt="Cover preview" />`
      : `<div class="cover-preview__blank">${icons.tree}<span>No cover chosen</span></div>`;
  });

  $("#pick-cover").addEventListener("click", openCoverPicker);
  $("#pick-tracks").addEventListener("click", openTrackPicker);

  $("#visual-input").addEventListener("input", (event) => {
    $("#visual-preview").innerHTML = visualPreviewMarkup(event.target.value);
  });
  $("#pick-visual").addEventListener("click", openVisualPicker);
  $("#clear-visual").addEventListener("click", () => {
    $("#visual-input").value = "";
    $("#visual-preview").innerHTML = visualPreviewMarkup("");
  });

  const list = $("#track-editor");
  list.addEventListener("click", (event) => {
    const up = event.target.closest("[data-up]");
    const down = event.target.closest("[data-down]");
    const remove = event.target.closest("[data-remove]");
    const tracks = state.editing.tracks;

    if (up) {
      const index = Number(up.dataset.up);
      [tracks[index - 1], tracks[index]] = [tracks[index], tracks[index - 1]];
      renderTrackEditor();
    } else if (down) {
      const index = Number(down.dataset.down);
      [tracks[index + 1], tracks[index]] = [tracks[index], tracks[index + 1]];
      renderTrackEditor();
    } else if (remove) {
      tracks.splice(Number(remove.dataset.remove), 1);
      renderTrackEditor();
    }
  });

  list.addEventListener("input", (event) => {
    const index = event.target.dataset.title;
    if (index === undefined) return;
    state.editing.tracks[Number(index)].title = event.target.value;
  });

  $("#release-form").addEventListener("submit", saveRelease);

  $("#release-form").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-genre-toggle]");
    if (!chip) return;
    const id = chip.dataset.genreToggle;
    const list = chip.dataset.genreScope === "album"
      ? state.editing.genres
      : state.editing.tracks[Number(chip.dataset.genreIndex)]?.genres;
    if (!Array.isArray(list)) return;
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
    chip.classList.toggle("is-on", at < 0);
  });
}

function hint(message, tone = "muted") {
  const node = $("#save-hint");
  if (!node) return;
  node.textContent = message;
  node.dataset.tone = tone;
}

async function saveRelease(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const release = state.editing;

  const title = String(data.get("title") || "").trim();
  if (!title) {
    hint("Give the release a title.", "error");
    return;
  }
  if (!release.tracks.length) {
    hint("Add at least one track from the music folder.", "error");
    return;
  }

  const releasedOn = String(data.get("released_on") || "") || null;
  const year = Number(data.get("year")) || (releasedOn ? Number(releasedOn.slice(0, 4)) : null);
  const id = release.id || `${slugify(title) || "release"}-${Date.now().toString(36).slice(-4)}`;

  const payload = {
    id,
    title,
    artist: String(data.get("artist") || "").trim() || CONFIG.artistName,
    type: String(data.get("type") || "single"),
    year,
    released_on: releasedOn,
    cover: String(data.get("cover") || "").trim(),
    visual: String(data.get("visual") || "").trim(),
    description: String(data.get("description") || "").trim(),
    genres: Array.isArray(release.genres) ? release.genres : [],
    tracks: release.tracks.map((track) => ({
      path: track.path,
      title: track.title.trim() || trackTitleFromPath(track.path),
      genres: Array.isArray(track.genres) ? track.genres : [],
    })),
  };

  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Saving…";

  try {
    await db.saveRelease(payload);
    await loadData();
    state.view = "releases";
    state.editing = null;
    renderPanel();
    toast("Release saved", "ok");
  } catch (error) {
    const suffix = /row-level security|permission/i.test(error.message)
      ? " Add your email to the admin_emails table in Supabase."
      : "";
    hint(`${error.message}.${suffix}`, "error");
    button.disabled = false;
    button.textContent = "Save release";
  }
}

/* ------------------------------------------------------------------ */
/* genres                                                            */
/* ------------------------------------------------------------------ */

function genreChips(selected, scope, index = "") {
  const chosen = new Set(Array.isArray(selected) ? selected : []);
  if (!state.genres.length) {
    return `<span class="hint">No genres yet — add them in the Genres tab.</span>`;
  }
  return state.genres
    .map((genre) => `<button type="button" class="genre-chip ${chosen.has(genre.id) ? "is-on" : ""}"
      data-genre-toggle="${esc(genre.id)}" data-genre-scope="${esc(scope)}" data-genre-index="${esc(String(index))}">${esc(genre.name)}</button>`)
    .join("");
}

function genresMarkup() {
  const rows = state.genres;
  return `
    <div class="panel-head">
      <div>
        <h1>Genres</h1>
        <p>Add genres here, then assign them to an album and to individual songs in the release editor.</p>
      </div>
    </div>

    <form class="genre-add" id="genre-form">
      <input name="name" placeholder="e.g. Ambient" maxlength="40" aria-label="Genre name" required />
      <button class="primary-btn" type="submit">${icons.plus} Add genre</button>
    </form>

    ${rows.length
      ? `<div class="genre-admin">${rows.map((genre) => {
          const albumUses = state.releases.filter((release) => release.genres.includes(genre.id)).length;
          const trackUses = state.releases.reduce(
            (sum, release) => sum + release.tracks.filter((track) => track.genres.includes(genre.id)).length,
            0,
          );
          return `<div class="genre-admin__row">
            <span>${esc(genre.name)}</span>
            <span class="hint">${albumUses} ${albumUses === 1 ? "album" : "albums"} · ${trackUses} ${trackUses === 1 ? "song" : "songs"}</span>
            <button class="ghost-btn ghost-btn--danger" data-delete-genre="${esc(genre.id)}">Delete</button>
          </div>`;
        }).join("")}</div>`
      : `<div class="empty-admin"><strong>No genres yet</strong>Add your first genre above.</div>`}`;
}

function bindGenres() {
  $("#genre-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = event.currentTarget.querySelector("input");
    const name = input.value.trim();
    const id = slugify(name);
    if (!name) return;
    if (!id) {
      toast("Use at least one letter or number in the name.", "error");
      return;
    }
    if (state.genres.some((genre) => genre.id === id)) {
      toast("That genre already exists.", "error");
      return;
    }
    try {
      await db.saveGenre(id, name);
      await loadData();
      renderPanel();
      toast("Genre added", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $$("[data-delete-genre]").forEach((button) =>
    button.addEventListener("click", async () => {
      const genre = state.genres.find((row) => row.id === button.dataset.deleteGenre);
      if (!genre) return;
      if (!confirm(`Delete the genre "${genre.name}"? It is removed from releases too.`)) return;
      button.disabled = true;
      try {
        const affected = state.releases.filter((release) => release.genres.includes(genre.id));
        await db.deleteGenre(genre.id);
        for (const release of affected) {
          await db
            .saveRelease({
              ...release,
              genres: release.genres.filter((id) => id !== genre.id),
              tracks: release.tracks.map((track) => ({
                ...track,
                genres: track.genres.filter((id) => id !== genre.id),
              })),
            })
            .catch(() => {});
        }
        await loadData();
        renderPanel();
        toast("Genre deleted", "ok");
      } catch (error) {
        button.disabled = false;
        toast(error.message, "error");
      }
    }),
  );
}

/* ------------------------------------------------------------------ */
/* pickers                                                            */
/* ------------------------------------------------------------------ */

function closeModal() {
  document.querySelector(".modal")?.remove();
}

function createModal(title, subtitle) {
  closeModal();
  const overlay = document.createElement("div");
  overlay.className = "modal";
  overlay.innerHTML = `
    <div class="modal__card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="modal__head">
        <div>
          <h2>${esc(title)}</h2>
          ${subtitle ? `<p>${esc(subtitle)}</p>` : ""}
        </div>
        <button class="icon-btn" data-close aria-label="Close">${icons.close}</button>
      </header>
      <div class="modal__body"></div>
      <footer class="modal__foot"></footer>
    </div>`;
  document.body.append(overlay);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay || event.target.closest("[data-close]")) closeModal();
  });
  return {
    body: overlay.querySelector(".modal__body"),
    foot: overlay.querySelector(".modal__foot"),
  };
}

async function ensureMedia(modal) {
  modal.body.innerHTML = `<p class="hint">Loading files from GitHub…</p>`;
  await media.ensure();
  if (media.error) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>Couldn't read the media repository</strong>${esc(media.error)}<br />Check <code>mediaRepoUrl</code> in <code>js/config.js</code> and that the repo is public.</div>`;
    return false;
  }
  return true;
}

function addMediaRefresh(container, reopen) {
  container.innerHTML = `<button class="ghost-btn" type="button" data-media-refresh>${icons.repeat} Refresh files</button>`;
  container.querySelector("[data-media-refresh]").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "Refreshing…";
    await media.load({ force: true });
    reopen();
  });
}

async function openCoverPicker() {
  const modal = createModal("Choose a cover", "Images from covers/ in your media repository");
  if (!(await ensureMedia(modal))) return;
  addMediaRefresh(modal.foot, openCoverPicker);

  if (!media.covers.length) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>No covers found</strong>Add .jpg, .png or .webp files to the <code>covers/</code> folder of your media repository, then refresh.</div>`;
    return;
  }

  modal.body.innerHTML = `<div class="cover-grid">${media.covers.map((cover) => `
    <button type="button" class="cover-option" data-cover="${esc(cover.path)}">
      <img src="${esc(media.urlFor(cover.path))}" alt="" loading="lazy" />
      <span>${esc(cover.name)}</span>
    </button>`).join("")}</div>`;

  modal.body.addEventListener("click", (event) => {
    const option = event.target.closest("[data-cover]");
    if (!option) return;
    const path = option.dataset.cover;
    $("#cover-input").value = path;
    $("#cover-preview").innerHTML = `<img src="${esc(media.urlFor(path))}" alt="Cover preview" />`;
    closeModal();
  });
}

function visualPreviewMarkup(value) {
  const src = value ? media.urlFor(String(value).trim()) : "";
  if (!src) return `<div class="visual-preview__blank">${icons.play}<span>Cover is used</span></div>`;
  if (isVideoPath(src)) return `<video src="${esc(src)}" muted loop autoplay playsinline></video>`;
  return `<img src="${esc(src)}" alt="Visual preview" />`;
}

async function openVisualPicker() {
  const modal = createModal("Choose a now-playing visual", "Videos from visuals/, or any image from covers/");
  if (!(await ensureMedia(modal))) return;
  addMediaRefresh(modal.foot, openVisualPicker);

  const options = [
    ...media.visuals.map((file) => ({ ...file, group: "visuals" })),
    ...media.covers.map((file) => ({ ...file, group: "covers" })),
  ];

  if (!options.length) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>Nothing to choose</strong>Add a video or image to <code>visuals/</code>, or a cover to <code>covers/</code>, then refresh.</div>`;
    return;
  }

  modal.body.innerHTML = `<div class="cover-grid">${options.map((visual) => {
    const src = media.urlFor(visual.path);
    const thumb = isVideoPath(src)
      ? `<div class="cover-option__video">${icons.play}</div>`
      : `<img src="${esc(src)}" alt="" loading="lazy" />`;
    return `<button type="button" class="cover-option" data-visual="${esc(visual.path)}">
      ${thumb}
      <span>${esc(visual.name)}</span>
      <em class="cover-option__group">${esc(visual.group)}</em>
    </button>`;
  }).join("")}</div>`;

  modal.body.addEventListener("click", (event) => {
    const option = event.target.closest("[data-visual]");
    if (!option) return;
    const path = option.dataset.visual;
    $("#visual-input").value = path;
    $("#visual-preview").innerHTML = visualPreviewMarkup(path);
    closeModal();
  });
}

async function openTrackPicker() {
  const modal = createModal("Add tracks", "Audio files from music/ in your media repository");
  if (!(await ensureMedia(modal))) return;

  if (!media.tracks.length) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>No audio found</strong>Add .mp3, .wav, .m4a or .flac files to the <code>music/</code> folder of your media repository, then refresh.</div>`;
    addMediaRefresh(modal.foot, openTrackPicker);
    return;
  }

  const existing = new Set(state.editing.tracks.map((track) => track.path));
  const selected = new Set();

  modal.body.innerHTML = `
    <input class="picker-search" id="picker-search" type="search" placeholder="Filter music files" autocomplete="off" />
    <div class="track-picker" id="track-picker"></div>`;
  modal.foot.innerHTML = `<button class="ghost-btn" type="button" id="picker-refresh">${icons.repeat} Refresh files</button><span class="hint" id="picker-count">0 selected</span><button class="primary-btn" id="add-tracks" disabled>Add selected</button>`;
  $("#picker-refresh").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "Refreshing…";
    await media.load({ force: true });
    openTrackPicker();
  });

  const paint = (filter = "") => {
    const needle = filter.trim().toLowerCase();
    const list = media.tracks.filter((track) => track.name.toLowerCase().includes(needle));
    const container = $("#track-picker");
    container.innerHTML = list.length
      ? list.map((track) => {
          const disabled = existing.has(track.path);
          return `<label class="pick-row ${disabled ? "is-disabled" : ""}">
            <input type="checkbox" value="${esc(track.path)}" ${disabled ? "disabled" : ""} ${selected.has(track.path) ? "checked" : ""} />
            <span class="pick-row__name">${esc(track.name)}</span>
            <span class="pick-row__size">${formatBytes(track.size)}</span>
          </label>`;
        }).join("")
      : `<p class="hint">No files match “${esc(filter)}”.</p>`;
  };

  paint();

  modal.body.querySelector("#picker-search").addEventListener("input", (event) => paint(event.target.value));
  modal.body.addEventListener("change", (event) => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement) || box.type !== "checkbox") return;
    if (box.checked) selected.add(box.value);
    else selected.delete(box.value);
    $("#picker-count").textContent = `${selected.size} selected`;
    $("#add-tracks").disabled = selected.size === 0;
  });

  $("#add-tracks").addEventListener("click", () => {
    for (const track of media.tracks) {
      if (!selected.has(track.path)) continue;
      state.editing.tracks.push({ path: track.path, title: trackTitleFromPath(track.path), genres: [] });
    }
    closeModal();
    renderTrackEditor();
    toast(`${selected.size} ${selected.size === 1 ? "track" : "tracks"} added`, "ok");
  });
}

/* ------------------------------------------------------------------ */
/* artists                                                            */
/* ------------------------------------------------------------------ */

function artistRows() {
  const rows = new Map();
  for (const release of state.releases) {
    const id = slugify(release.artist);
    if (!id) continue;
    const entry = rows.get(id) || { id, name: release.artist, bio: "", image: "", banner: "", banner_color: "", verified: false, links: [], saved: false, releases: [] };
    entry.releases.push(release);
    rows.set(id, entry);
  }
  for (const artist of state.artists) {
    const entry = rows.get(artist.id) || { id: artist.id, name: artist.name, bio: "", image: "", banner: "", banner_color: "", verified: false, links: [], saved: false, releases: [] };
    entry.name = artist.name;
    entry.bio = artist.bio;
    entry.image = artist.image;
    entry.banner = artist.banner;
    entry.banner_color = artist.banner_color;
    entry.verified = Boolean(artist.verified);
    entry.links = artist.links;
    entry.saved = true;
    rows.set(artist.id, entry);
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function matchingReleases(name) {
  const id = slugify(name || "");
  return state.releases.filter((release) => slugify(release.artist) === id);
}

function artistAssetUrl(path) {
  const src = media.urlFor(path);
  const marker = "/assets/";
  const index = src.indexOf(marker);
  if (index >= 0 && src.startsWith(location.origin)) return `..${src.slice(index)}`;
  return src;
}

function artistPortraitMarkup(artist) {
  const src = artist.image
    ? artistAssetUrl(artist.image)
    : artist.releases[0]
      ? artistAssetUrl(artist.releases[0].cover)
      : "";
  return src ? `<img src="${esc(src)}" alt="" loading="lazy" />` : `<span class="blank">${icons.tree}</span>`;
}

function artistImagePreview(value) {
  const src = value ? artistAssetUrl(String(value).trim()) : "";
  if (!src) return `<div class="cover-preview__blank">${icons.tree}<span>No portrait</span></div>`;
  return `<img src="${esc(src)}" alt="Artist portrait preview" />`;
}

function artistBannerPreview(value, color) {
  const src = value ? artistAssetUrl(String(value).trim()) : "";
  if (src) return `<img src="${esc(src)}" alt="Artist banner preview" />`;
  const solid = hexColor(color);
  if (solid) return `<div class="banner-preview__solid" style="background:${solid}"></div>`;
  return `<div class="banner-preview__blank">${icons.tree}<span>No banner</span></div>`;
}

function artistsMarkup() {
  const rows = artistRows();
  return `
    <div class="panel-head">
      <div>
        <h1>Artists</h1>
        <p>${rows.length} ${rows.length === 1 ? "artist page" : "artist pages"}. Releases are matched to a page by artist name.</p>
      </div>
      <div class="panel-head__actions">
        <button class="primary-btn" id="new-artist">${icons.plus} New artist profile</button>
      </div>
    </div>
    ${rows.length
      ? `<div class="artist-list">${rows.map((artist) => `
          <article class="artist-list__row">
            <div class="artist-list__art">${artistPortraitMarkup(artist)}</div>
            <div class="artist-list__main">
              <strong>${esc(artist.name)}</strong>
              <span>${artist.releases.length} ${artist.releases.length === 1 ? "release" : "releases"} · ${fmtFull(artist.releases.reduce((sum, release) => sum + totalPlays(release), 0))} streams${artist.saved ? "" : " · no profile yet"}</span>
            </div>
            <div class="artist-list__actions">
              <button class="ghost-btn" data-edit-artist="${esc(artist.id)}">${artist.saved ? "Edit profile" : "Customize"}</button>
              ${artist.saved ? `<button class="ghost-btn ghost-btn--danger" data-delete-artist="${esc(artist.id)}">Delete</button>` : ""}
            </div>
          </article>`).join("")}</div>`
      : `<div class="empty-admin"><strong>No artists yet</strong>Artists appear here automatically when a release uses their name.</div>`}`;
}

function bindArtistList() {
  $("#new-artist")?.addEventListener("click", () => openArtistEditor(null));

  $$("[data-edit-artist]").forEach((button) =>
    button.addEventListener("click", () => {
      const artist = artistRows().find((row) => row.id === button.dataset.editArtist);
      if (artist) openArtistEditor(artist);
    }),
  );

  $$("[data-delete-artist]").forEach((button) =>
    button.addEventListener("click", async () => {
      const artist = state.artists.find((row) => row.id === button.dataset.deleteArtist);
      if (!artist) return;
      if (!confirm(`Delete the profile for "${artist.name}"? Releases and streams stay untouched.`)) return;
      button.disabled = true;
      try {
        await db.deleteArtist(artist.id);
        await loadData();
        renderPanel();
        toast("Artist profile deleted", "ok");
      } catch (error) {
        button.disabled = false;
        toast(error.message, "error");
      }
    }),
  );
}

function openArtistEditor(artist) {
  state.editingArtist = artist
    ? {
        id: artist.id,
        originalId: artist.saved ? artist.id : "",
        name: artist.name,
        bio: artist.bio || "",
        image: artist.image || "",
        banner: artist.banner || "",
        banner_color: artist.banner_color || "",
        verified: Boolean(artist.verified),
        links: (artist.links || []).map((link) => ({ ...link })),
      }
    : { id: "", originalId: "", name: "", bio: "", image: "", banner: "", banner_color: "", verified: false, links: [] };
  state.view = "artist-editor";
  renderPanel();
  window.scrollTo({ top: 0 });
}

function artistEditorMarkup() {
  const artist = state.editingArtist;
  const count = matchingReleases(artist.name).length;
  return `
    <div class="panel-head">
      <div>
        <h1>${artist.originalId ? "Edit artist" : "Artist profile"}</h1>
        <p>Releases are matched by name, so keep the spelling identical to the artist on your releases.</p>
      </div>
      <span class="hint" id="artist-hint"></span>
    </div>

    <form class="editor" id="artist-form" novalidate>
      <div class="editor__grid">
        <div class="card-panel editor__fields">
          <label>
            Artist name
            <input name="name" value="${esc(artist.name)}" placeholder="pineMusic" required />
          </label>
          <p class="hint" id="artist-match">${count} ${count === 1 ? "release uses" : "releases use"} this name.</p>
          <label class="check-row">
            <input type="checkbox" name="verified" ${artist.verified ? "checked" : ""} />
            <span>Verified by pineMusic — shows a check under the artist's name.</span>
          </label>
          <label>
            Bio
            <textarea name="bio" rows="6" placeholder="A few lines about this artist.">${esc(artist.bio)}</textarea>
          </label>
        </div>

        <aside class="card-panel cover-panel">
          <span class="panel-label">Portrait</span>
          <div class="cover-preview cover-preview--round" id="artist-preview">${artistImagePreview(artist.image)}</div>
          <label>
            Image path or URL
            <input id="artist-image" name="image" value="${esc(artist.image)}" placeholder="artists/pinemusic.jpg" />
          </label>
          <button type="button" class="ghost-btn" id="pick-artist-image">${icons.disc} Choose from artists/</button>

          <span class="panel-label" style="margin-top:18px">Banner</span>
          <div class="banner-preview" id="artist-banner-preview">${artistBannerPreview(artist.banner, artist.banner_color)}</div>
          <label>
            Banner path or URL
            <input id="artist-banner" name="banner" value="${esc(artist.banner)}" placeholder="banners/pinemusic.jpg" />
          </label>
          <button type="button" class="ghost-btn" id="pick-artist-banner">${icons.disc} Choose from banners/</button>
          <label>
            Or a solid colour
            <span class="color-row">
              <input type="color" id="artist-banner-color-pick" value="${hexColor(artist.banner_color) || "#1b2a1e"}" aria-label="Pick a banner colour" />
              <input id="artist-banner-color" name="banner_color" value="${esc(artist.banner_color)}" placeholder="#1b2a1e (optional)" spellcheck="false" autocomplete="off" />
            </span>
          </label>
          <p class="hint">The image wins when both are set; the colour is used on its own otherwise.</p>
        </aside>
      </div>

      <div class="card-panel">
        <div class="panel-head" style="margin-bottom:10px">
          <div>
            <span class="panel-label" style="margin:0">Links</span>
            <p class="hint">Shown as buttons on the artist page.</p>
          </div>
          <button type="button" class="ghost-btn" id="add-artist-link">${icons.plus} Add link</button>
        </div>
        <div class="link-editor" id="link-editor"></div>
      </div>

      <div class="editor__actions">
        <button class="primary-btn" type="submit">${icons.check} Save artist</button>
        <button type="button" class="ghost-btn" id="cancel-artist">Cancel</button>
      </div>
    </form>`;
}

function renderArtistLinkEditor() {
  const container = $("#link-editor");
  if (!container) return;
  const links = state.editingArtist.links;
  container.innerHTML = links.length
    ? links.map((link, index) => `
        <div class="link-row">
          <input data-link-label="${index}" value="${esc(link.label)}" placeholder="Instagram" aria-label="Link label" />
          <input data-link-url="${index}" value="${esc(link.url)}" placeholder="https://instagram.com/you" aria-label="Link URL" />
          <button type="button" class="icon-btn icon-btn--danger" data-remove-link="${index}" aria-label="Remove link">${icons.close}</button>
        </div>`).join("")
    : `<p class="hint">No links yet.</p>`;
}

function bindArtistEditor() {
  renderArtistLinkEditor();

  $("#cancel-artist").addEventListener("click", () => {
    state.editingArtist = null;
    state.view = "artists";
    renderPanel();
  });

  $("#add-artist-link").addEventListener("click", () => {
    state.editingArtist.links.push({ label: "", url: "" });
    renderArtistLinkEditor();
  });

  $("#link-editor").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-remove-link]");
    if (!remove) return;
    state.editingArtist.links.splice(Number(remove.dataset.removeLink), 1);
    renderArtistLinkEditor();
  });

  $("#link-editor").addEventListener("input", (event) => {
    const index = event.target.dataset.linkUrl ?? event.target.dataset.linkLabel;
    if (index === undefined) return;
    const key = event.target.dataset.linkUrl !== undefined ? "url" : "label";
    state.editingArtist.links[Number(index)][key] = event.target.value;
  });

  $("#artist-image").addEventListener("input", (event) => {
    $("#artist-preview").innerHTML = artistImagePreview(event.target.value);
  });

  $("#pick-artist-image").addEventListener("click", openArtistImagePicker);

  const bannerInput = $("#artist-banner");
  const bannerColorInput = $("#artist-banner-color");
  const bannerColorPick = $("#artist-banner-color-pick");
  const refreshBannerPreview = () => {
    $("#artist-banner-preview").innerHTML = artistBannerPreview(bannerInput.value, bannerColorInput.value);
  };

  bannerInput.addEventListener("input", refreshBannerPreview);
  bannerColorInput.addEventListener("input", () => {
    const valid = hexColor(bannerColorInput.value);
    if (valid) bannerColorPick.value = valid;
    refreshBannerPreview();
  });
  bannerColorPick.addEventListener("input", () => {
    bannerColorInput.value = bannerColorPick.value;
    refreshBannerPreview();
  });

  $("#pick-artist-banner").addEventListener("click", openArtistBannerPicker);

  const nameInput = $("#artist-form input[name='name']");
  nameInput.addEventListener("input", () => {
    const count = matchingReleases(nameInput.value).length;
    $("#artist-match").textContent = `${count} ${count === 1 ? "release uses" : "releases use"} this name.`;
  });

  $("#artist-form").addEventListener("submit", saveArtist);
}

async function saveArtist(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const hintNode = $("#artist-hint");
  const name = String(data.get("name") || "").trim();
  const id = slugify(name);

  if (!name) {
    hintNode.textContent = "Give the artist a name.";
    hintNode.dataset.tone = "error";
    return;
  }
  if (!id) {
    hintNode.textContent = "Use at least one letter or number in the name.";
    hintNode.dataset.tone = "error";
    return;
  }

  const links = state.editingArtist.links
    .map((link) => ({ label: String(link.label || "").trim() || "Link", url: String(link.url || "").trim() }))
    .filter((link) => link.url);

  const rawColor = String(data.get("banner_color") || "").trim();
  if (rawColor && !hexColor(rawColor)) {
    hintNode.textContent = "Banner colour must be a hex value like #1b2a1e.";
    hintNode.dataset.tone = "error";
    return;
  }

  const payload = {
    id,
    name,
    bio: String(data.get("bio") || "").trim(),
    image: String(data.get("image") || "").trim(),
    banner: String(data.get("banner") || "").trim(),
    banner_color: hexColor(rawColor),
    verified: Boolean(data.get("verified")),
    links,
  };

  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Saving…";

  try {
    await db.saveArtist(payload);
    if (state.editingArtist.originalId && state.editingArtist.originalId !== id) {
      await db.deleteArtist(state.editingArtist.originalId).catch(() => {});
    }
    await loadData();
    state.editingArtist = null;
    state.view = "artists";
    renderPanel();
    toast("Artist profile saved", "ok");
  } catch (error) {
    hintNode.textContent = error.message;
    hintNode.dataset.tone = "error";
    button.disabled = false;
    button.textContent = "Save artist";
  }
}

async function openArtistBannerPicker() {
  const modal = createModal("Choose a banner", "Images from banners/ in your media repository");
  if (!(await ensureMedia(modal))) return;
  addMediaRefresh(modal.foot, openArtistBannerPicker);

  if (!media.banners.length) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>No banners found</strong>Add wide .jpg, .png or .webp files to the <code>banners/</code> folder of your media repository, then refresh.</div>`;
    return;
  }

  modal.body.innerHTML = `<div class="cover-grid">${media.banners.map((image) => `
    <button type="button" class="cover-option cover-option--wide" data-artist-banner="${esc(image.path)}">
      <img src="${esc(artistAssetUrl(image.path))}" alt="" loading="lazy" />
      <span>${esc(image.name)}</span>
    </button>`).join("")}</div>`;

  modal.body.addEventListener("click", (event) => {
    const option = event.target.closest("[data-artist-banner]");
    if (!option) return;
    const path = option.dataset.artistBanner;
    $("#artist-banner").value = path;
    $("#artist-banner-preview").innerHTML = artistBannerPreview(path, $("#artist-banner-color").value);
    closeModal();
  });
}

async function openArtistImagePicker() {
  const modal = createModal("Choose a portrait", "Images from artists/ in your media repository");
  if (!(await ensureMedia(modal))) return;
  addMediaRefresh(modal.foot, openArtistImagePicker);

  if (!media.artistImages.length) {
    modal.body.innerHTML = `<div class="notice-inline"><strong>No portraits found</strong>Add .jpg, .png or .webp files to the <code>artists/</code> folder of your media repository, then refresh.</div>`;
    return;
  }

  modal.body.innerHTML = `<div class="cover-grid">${media.artistImages.map((image) => `
    <button type="button" class="cover-option cover-option--round" data-artist-image="${esc(image.path)}">
      <img src="${esc(artistAssetUrl(image.path))}" alt="" loading="lazy" />
      <span>${esc(image.name)}</span>
    </button>`).join("")}</div>`;

  modal.body.addEventListener("click", (event) => {
    const option = event.target.closest("[data-artist-image]");
    if (!option) return;
    const path = option.dataset.artistImage;
    $("#artist-image").value = path;
    $("#artist-preview").innerHTML = artistImagePreview(path);
    closeModal();
  });
}

/* ------------------------------------------------------------------ */
/* streams                                                            */
/* ------------------------------------------------------------------ */

/** Save both library switches together so one does not wipe the other. */
async function saveLibrary(patch) {
  const next = {
    song_sync: state.settings.song_sync,
    song_links: state.settings.song_links,
    ...patch,
  };
  await db.saveSetting("library", { song_sync: next.song_sync, song_links: next.song_links });
  state.settings = next;
  renderPanel();
}

/** "Release track title" for a releaseId::path key. */
function trackKeyLabel(key) {
  const [releaseId, path] = String(key).split("::");
  const release = state.releases.find((row) => row.id === releaseId);
  const track = release?.tracks.find((row) => row.path === path);
  return track && release ? `${track.title} — ${release.title}` : String(key);
}

function sharedGroupsMarkup() {
  const options = [];
  for (const release of state.releases) {
    for (const track of release.tracks) {
      options.push({ key: `${release.id}::${track.path}`, label: `${track.title} — ${release.title}` });
    }
  }
  const groups = state.settings.song_links;

  return `
    <section class="setting-card">
      <div class="setting-card__text">
        <strong>Different files, one song</strong>
        <p>A remaster can have its own file and its own title, so automatic matching misses it. Tick two or more tracks and they share one stream count everywhere.</p>
      </div>
    </section>
    ${groups.length
      ? `<div class="song-sync">${groups.map((group) => `
          <div class="song-sync__row">
            <div class="song-sync__text">
              <strong>${esc(trackKeyLabel(group.tracks[0]))}${group.tracks.length > 1 ? ` +${group.tracks.length - 1}` : ""}</strong>
              <span>${group.tracks.map((key) => esc(trackKeyLabel(key))).join(" · ")}</span>
            </div>
            <button class="ghost-btn ghost-btn--danger" type="button" data-remove-song-link="${esc(group.id)}">Unlink</button>
          </div>`).join("")}</div>`
      : ""}
    <form class="song-link" id="song-link-form">
      ${options.length > 1
        ? `<div class="song-link__list">${options.map((option) => `
            <label class="song-link__row">
              <input type="checkbox" name="tracks" value="${esc(option.key)}" />
              <span>${esc(option.label)}</span>
            </label>`).join("")}</div>`
        : `<p class="hint">Add a second track before linking songs.</p>`}
      <button class="primary-btn" type="submit">${icons.plus} Share streams for selected</button>
    </form>`;
}

function bindStreams() {
  $$("[data-song-sync]").forEach((input) =>
    input.addEventListener("change", async () => {
      const group = input.dataset.songSync;
      const enabled = input.checked;
      input.disabled = true;
      const map = { ...state.settings.song_sync };
      if (enabled) delete map[group];
      else map[group] = false;
      try {
        await saveLibrary({ song_sync: map });
        toast(enabled ? "This song's streams are shared" : "Each release keeps its own count", "ok");
      } catch (error) {
        input.checked = !enabled;
        input.disabled = false;
        toast(error.message, "error");
      }
    }),
  );

  $("#song-link-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const checked = [...event.currentTarget.querySelectorAll("input[name='tracks']:checked")].map(
      (input) => input.value,
    );
    if (checked.length < 2) {
      toast("Tick at least two tracks.", "error");
      return;
    }
    const used = new Set(state.settings.song_links.flatMap((group) => group.tracks));
    const fresh = checked.filter((key) => !used.has(key));
    if (fresh.length < 2) {
      toast("Those tracks already share a count.", "error");
      return;
    }
    const links = [...state.settings.song_links, { id: `link-${Date.now().toString(36)}`, tracks: fresh }];
    const button = event.currentTarget.querySelector("button[type='submit']");
    if (button) button.disabled = true;
    try {
      await saveLibrary({ song_links: links });
      toast("Tracks now share one stream count", "ok");
    } catch (error) {
      if (button) button.disabled = false;
      toast(error.message, "error");
    }
  });

  $$("[data-remove-song-link]").forEach((button) =>
    button.addEventListener("click", async () => {
      const links = state.settings.song_links.filter((group) => group.id !== button.dataset.removeSongLink);
      button.disabled = true;
      try {
        await saveLibrary({ song_links: links });
        toast("Tracks unlinked", "ok");
      } catch (error) {
        button.disabled = false;
        toast(error.message, "error");
      }
    }),
  );

  $("#refresh-streams")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await loadData();
      renderPanel();
      toast("Streams refreshed", "ok");
    } catch (error) {
      button.disabled = false;
      toast(error.message, "error");
    }
  });

  $$("[data-save-stream]").forEach((button) => {
    button.addEventListener("click", async () => {
      const input = button.closest(".stream-row")?.querySelector(".stream-input");
      if (!input) return;
      const plays = Math.max(0, Math.floor(Number(input.value) || 0));
      const releaseId = button.dataset.streamRelease;
      const trackPath = button.dataset.streamPath;
      button.disabled = true;
      button.textContent = "…";
      try {
        const saved = await db.setStream(releaseId, trackPath, plays);
        state.streams[`${releaseId}::${trackPath}`] = Number(saved?.plays ?? plays);
        renderPanel();
        toast("Stream count updated", "ok");
      } catch (error) {
        button.disabled = false;
        button.textContent = "Set";
        toast(error.message, "error");
      }
    });
  });
}

function matchingSongsMarkup() {
  const songs = matchingSongs();
  if (!songs.length) {
    return `<div class="notice-inline"><strong>No matching songs yet</strong>A song needs to appear on more than one release before it can share its streams.</div>`;
  }
  return `
    <div class="song-sync">
      ${songs.map((song) => `
        <div class="song-sync__row">
          <div class="song-sync__text">
            <strong>${esc(song.title)}</strong>
            <span>${esc(song.artist)} · ${song.releases.map((release) => esc(release.title)).join(" · ")}</span>
          </div>
          <label class="switch">
            <input type="checkbox" data-song-sync="${esc(song.group)}" ${songSynced(song.group) ? "checked" : ""} />
            <span class="switch__track" aria-hidden="true"></span>
            <span class="switch__text">Share streams</span>
          </label>
        </div>`).join("")}
    </div>`;
}

function streamsMarkup() {
  const total = libraryTotal();
  const trackCount = state.releases.reduce((sum, release) => sum + release.tracks.length, 0);
  const releases = [...state.releases].sort((a, b) => totalPlays(b) - totalPlays(a));

  return `
    <div class="panel-head">
      <div>
        <h1>Streams</h1>
        <p>A play counts once per track after ${CONFIG.streamAfterSeconds} seconds. Type any number and press Set to correct or import counts.</p>
      </div>
      <button class="ghost-btn" id="refresh-streams">${icons.repeat} Refresh</button>
    </div>

    <section class="setting-card">
      <div class="setting-card__text">
        <strong>Stream sync</strong>
        <p>When a song comes out as a single and also sits on an album or EP, its streams are combined and the same number shows on both. Matching is automatic, by song title and artist. Each matching song has its own switch below, so one song can share its streams while another keeps each release separate.</p>
      </div>
    </section>

    ${matchingSongsMarkup()}

    ${sharedGroupsMarkup()}

    <div class="stat-grid">
      <div class="stat"><span>Global streams</span><strong>${fmtFull(total)}</strong></div>
      <div class="stat"><span>Releases</span><strong>${state.releases.length}</strong></div>
      <div class="stat"><span>Tracks</span><strong>${trackCount}</strong></div>
    </div>

    ${releases.length
      ? `<div class="stream-cards">${releases.map((release) => `
          <details class="stream-card">
            <summary>
              <span class="stream-card__title">${esc(release.title)}</span>
              <span class="stream-card__meta">${typeLabel(release.type)}${release.year ? ` · ${release.year}` : ""}</span>
              <strong>${fmtFull(totalPlays(release))}</strong>
            </summary>
            <ul class="stream-tracks">
              ${release.tracks.map((track) => `
                <li class="stream-row">
                  <span class="stream-row__title">${esc(track.title)}</span>
                  <span class="stream-edit">
                    <input class="stream-input" type="number" min="0" step="1" value="${playsFor(release.id, track.path)}"
                           data-stream-release="${esc(release.id)}" data-stream-path="${esc(track.path)}"
                           aria-label="Streams for ${esc(track.title)}" />
                    <button class="ghost-btn" data-save-stream
                            data-stream-release="${esc(release.id)}" data-stream-path="${esc(track.path)}">Set</button>
                  </span>
                </li>`).join("")}
            </ul>
          </details>`).join("")}</div>`
      : `<div class="empty-admin"><strong>No streams yet</strong>Publish a release and share the link — streams show up here.</div>`}`;
}

/* ------------------------------------------------------------------ */
/* start                                                              */
/* ------------------------------------------------------------------ */

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModal();
});

document.addEventListener(
  "error",
  (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    image.style.visibility = "hidden";
    image.alt = "";
  },
  true,
);

boot();
