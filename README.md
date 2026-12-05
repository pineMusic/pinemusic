# pineMusic

A Spotify-style music site that is **entirely static** — no build step, no server — plus a private master login for publishing albums, EPs and singles, editable stream counts, customisable artist pages, and a now-playing visual panel.

- **Audio, covers, visuals and artist portraits** live in a GitHub repository you point at with one URL.
- **Release metadata and artist profiles** live in Supabase.
- **Stream counts** are global and persistent: every visitor increments the same Postgres rows.
- **Master login** is protected by a password, a 6-digit authenticator code, an email allowlist and row level security.

Everything runs on GitHub Pages, Cloudflare Pages, Netlify or any static host.

---

## 1. What's in the box

```
index.html              the public site (hash routing, no server)
404.html                friendly not-found page
master-login123/        the master login + release manager
css/app.css             public styles
css/admin.css           admin styles
js/config.js            ← the only file you edit to go live
js/app.js               routing, views (incl. artist pages), player wiring
js/player.js            audio queue + stream counting
js/store.js             catalogue + counters (Supabase or demo)
js/db.js                Supabase REST client
js/media.js             reads covers/, music/, visuals/ and artists/ from GitHub
js/durations.js         background track-length probing
supabase/schema.sql     database, policies and the counter function
assets/                 logo, demo covers, demo audio
```

Until you add credentials, the site runs a **demo catalogue** with local audio and browser-local counters. That's what you're seeing on first load.

---

## 2. The media repository

Create (or reuse) a **public** GitHub repository. It only needs two folders:

```
pineMusic-media/
├── covers/
│   ├── timberline.jpg
│   └── frostline.webp
├── music/
│   ├── 01 - Timberline.mp3
│   ├── 02 - First Light.mp3
│   └── frostline/          (subfolders are fine)
│       └── 01 - Frostline.wav
├── visuals/
│   ├── timberline.mp4      (optional now-playing loop)
│   └── amber-static.jpg
├── artists/
│   └── pinemusic.jpg       (optional artist page portrait)
└── banners/
    └── pinemusic.jpg       (optional wide artist page banner)
```

- `covers/` — `.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`, `.gif`
- `music/` — `.mp3`, `.wav`, `.m4a`, `.ogg`, `.flac`, `.aac`, `.opus`
- `visuals/` — optional: `.mp4`, `.webm`, `.jpg`, `.png`, `.webp`, `.gif` shown in the now-playing panel beside the player
- `artists/` — optional portraits (`.jpg`, `.png`, `.webp`, `.avif`, `.gif`) you can pick for an artist page
- `banners/` — optional wide images for the top of an artist page (about 3:1, e.g. 1500×500)

The site lists the repo through the GitHub API (cached for 15 minutes) and streams files from `raw.githubusercontent.com`. The repository must be public: audio players can't send an auth token to a private repo.

> Unauthenticated GitHub API calls are limited to 60 per hour per IP. The site caches the file list in `sessionStorage` for 15 minutes, so normal browsing won't hit that limit.

---

## 3. Supabase (auth + global counter)

1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. Open **SQL Editor**, paste all of `supabase/schema.sql`, and run it.
3. Under **Authentication → Users**, add a user with your email and a password you choose.
4. Under **Authentication → Providers → Email**, turn **off** "Enable sign ups" so nobody else can create an account.
5. Run this to allow that account to publish (replace the email):
   ```sql
   insert into public.admin_emails (email)
   values ('you@example.com')
   on conflict (email) do nothing;
   ```
6. Copy **Project URL** and the **anon / publishable key** from **Project Settings → API**.

**Is it free?** Yes. Supabase's Free plan is $0 with a 500 MB database, 5 GB egress, 50,000 monthly users and unlimited API requests — far more than this app needs. The one catch is that a Free project pauses after a week with no database activity; a few visits to the site each week keep it awake, and you can restore a paused project from the dashboard. Re-running `schema.sql` after an update is safe: every statement is idempotent.

### How only you can get in

There is **no secret key in this repository**. `supabaseAnonKey` is the public key — the same one every visitor downloads — but it is only allowed to read public catalogue data and call `increment_stream`. It cannot write a release, edit a counter or read your account. Publish rights come from being signed in as an email listed in `admin_emails`, and the database policies enforce that, not the web page.

The master login adds a second factor on top of the password:

1. Sign in at `/master-login123/` with your email and password.
2. The first time, the page shows a QR code and a manual key. Scan it with Google Authenticator, 1Password, Authy or any TOTP app and enter the 6-digit code.
3. Every later sign-in asks for the current 6-digit code after the password.
4. `is_admin()` in `schema.sql` requires the session to be at `aal2`, so even a stolen password alone cannot publish anything — database writes are refused until the second factor is verified.

Keep the manual key somewhere safe (a password manager entry is ideal). **Recovery:** if you lose the authenticator, open Supabase → **Authentication → Users**, select your user, and delete the TOTP factor under **Multi-factor**; the next sign-in re-enrolls. If you ever suspect the password is known to someone else, change it in the same screen and revoke sessions.

Also keep **Enable sign ups** off (step 4 above). Without it, nobody can create an account, and even if they could, their email would not be in `admin_emails`.

### How the stream counter works

- `stream_counts` has one row per `(release_id, track_path)` with a `plays` bigint.
- The browser calls the Postgres function `increment_stream(p_release, p_track)`, which does an atomic upsert (`plays = plays + 1`). No client can reset or read-modify-write the value.
- A play is counted once per playback, after `streamAfterSeconds` (20 by default, or halfway through tracks shorter than twice that).
- The UI increments optimistically, then replaces the number with the value returned by Postgres.
- Per-release and site-wide totals are summed from those rows, so the counter is global across every visitor and survives deployments.

In demo mode the same flow runs against `localStorage` instead.

---

## 4. Configure and run

Edit `js/config.js`:

```js
export const CONFIG = {
  siteName: "pineMusic",
  artistName: "pineMusic",
  mediaRepoUrl: "https://github.com/yourname/pinemusic-media",
  mediaBranch: "",                       // blank = default branch
  supabaseUrl: "https://xxxxxxxx.supabase.co",
  supabaseAnonKey: "eyJhbGciOi...",
  streamAfterSeconds: 20,
};
```

Run it locally (any static server works):

```bash
python3 -m http.server 4173 --bind 127.0.0.1
# open http://127.0.0.1:4173
```

The master login is the folder itself, so the URL is:

```
https://your-site/master-login123/
```

Rename the `master-login123/` folder to change that path (keep the trailing slash). The page is `noindex` and is never linked from the public site. It is still a public URL, so the real protection is the Supabase account + `admin_emails` allowlist, not the path.

### Artist pages

Every artist name used on a release automatically gets a page at `#/artist/<slug>` (for example `pineMusic` → `#/artist/pinemusic`). There is no Artists tab — artists show up in search results by name (or by release/artist match), and link to their page. Out of the box that page shows their releases, total streams and most-streamed tracks.

To customise it, open the master login → **Artists** → **Customize** (or **New artist profile**). You can set:

- a **portrait** — pick one from `artists/` in the media repository or paste any URL;
- a **banner** — a wide image from `banners/`, shown behind the header;
- a **banner colour** — a solid hex colour (for example `#1b2a1e`) used instead of an image when no banner image is set;
- a **bio**;
- **links** (Bandcamp, Instagram, YouTube…) shown as buttons on the page.

Artist pages also show **weekly streams** — the rolling seven-day window, or the days counted so far before the first week is complete (see below).

The page is matched to releases by the artist's **name**, so keep the spelling identical to the name in each release. Renaming the profile updates the match; deleting a profile only removes the customisation, never the releases or counters.

### Verified artists

Every artist profile has a **Verified by pineMusic** checkbox in the master login. When on, a check badge with that wording appears under the artist's name on their page. The `pineMusic` artist profile itself belongs to the master account and is verified by default.

### Genres

The **Genres** tab in the master login is where genres are created and deleted. Genres are then assigned in the release editor: **Album genres** apply to the release as a whole, and each track has its own genre chips under its title. Album genres show as tags on the release page (they link to a filtered library view) and track genres show under each track name.

### Publishing a release

Sign in at the master login, then **New release**:

1. Pick **Album / EP / Single**, title, artist, year and release date.
2. Choose a cover from `covers/` (or paste a path/URL).
3. Optionally pick a **now-playing visual** from `visuals/` — a still image or a muted looping video that appears in the side panel while the release plays. Leave it empty and the cover is used.
4. Add tracks from `music/` — click to select several, then reorder them and rename titles.
5. Save. The public site reads the new release on the next load.

Deleting a release only removes the catalogue entry; the audio files stay in your repository.

### Weekly streams and the artist Popular tab

Every play is recorded twice: in the all-time counter and in a per-day bucket (`stream_daily`). The week is a **rolling seven-day window** — each new day is added and the day that falls out the back is dropped, so the number moves one day at a time instead of jumping once a week.

- An artist page shows **Weekly streams** on the same line as the release, track and stream counts. Before the artist has **seven full days** of history the window is only as long as the history, so the number is that many days of streams.
- An artist page is one view: **Popular** tracks at the top, then the **Releases** section below. Popular ranks that artist's tracks on the same window: a track with a full week and plays is ranked by its weekly plays; a track without weekly data is ranked by its all-time stream count. Each row is marked `7d` or `all` so the two are never confused.
- Releases has three filters: **Popular releases** (the default, most played first), **Albums**, and **Singles and EPs**.
- The artist's weekly streams total stays in the header, and the same figure sits with the artist name in the now-playing rail.

Because the buckets start on the day the table is created, numbers only begin counting from then — past plays cannot be reconstructed into days. Re-run `supabase/schema.sql` once after updating to create `stream_daily` and the `track_stream_week` view.

### Stream sync for matching songs

A song that comes out as a single and also sits on an album or EP counts as **one song**. Matching is automatic — same artist plus the same normalised title — so guest credits, remaster tags and punctuation are ignored ("Song (feat. X)" matches "Song"; "Song (Live)" stays separate). The single, the album track and the artist **Popular** tab all show the combined total, and the song appears once in Popular, linked to the single.

The **Streams** tab lists every song that appears on more than one release, each with its own **Share plays** switch. Turning a song off keeps each release's plays separate for that song only; other songs keep sharing. The choices are saved in Supabase (`site_settings`), so they apply to every visitor. Re-run `supabase/schema.sql` once after updating to create the table.

### Setting or importing stream counts

Open the **Streams** tab, type a number next to any track and press **Set**. That writes the exact value to the global counter, so you can seed numbers from another platform or fix a mistake. Every listener sees the new total immediately.

---

### Listener accounts and playlists

Anyone can create a free account from **Sign in** in the sidebar (or `#/account`). These accounts are listeners only: they can build playlists, and nothing in that area can publish, edit or delete music. Every playlist row is owned by the account that created it and protected by row level security, so one listener cannot change another's playlists.

- **Usernames.** Every account picks a username at sign-up: 4–19 characters, letters, numbers and underscore. Usernames are unique (case-insensitive) and public — they are the only identity a listener shows. Accounts created before usernames existed are asked to pick one the first time they sign in, and cannot use the site until they do.
- **Public profiles.** A listener's profile lives at `#/u/<username>` and lists the playlists they have made public. No email address is ever exposed.
- **Public playlists.** Open one of your playlists and press **Make public** to give it a public link and show it on your profile. Press **Make private** to take it back.
- **+** on any track adds it to a playlist, or creates a new one in the same dialog.
- The heart on any track toggles it in **Liked Songs**, an automatic playlist created with each account and impossible to delete. Liked Songs always stays private. The heart and **+** sit at the end of every track row, in the Popular list as well as a release.
- **Share** on a release or artist page shares that page's link with the system share sheet, or copies it when there is none; the share button in the player and the now-playing rail shares the track that is playing.
- Your playlists are listed in the sidebar under the account, and live at `#/playlist/<id>` with play, remove and delete.
- Sign-ups are enabled on the Supabase project. If email confirmation is turned on, the username is kept and claimed automatically the first time the account signs in.
- Re-run `supabase/schema.sql` once after updating to create `profiles`, add `playlists.is_public` and the public-read policies.

## 5. Deploy

### GitHub Pages

1. Push this folder to a repository.
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Wait for the build. The site is at `https://<user>.github.io/<repo>/`.

`.nojekyll` is included so every file is served as-is.

All internal links are relative (`assets/…`, `#/release/…`), so the site works from a subpath. If you use the `404.html`, its links assume the domain root — adjust if you deploy to a subpath.

### Cloudflare Pages

1. **Workers & Pages → Create → Pages → Connect to Git**.
2. Framework preset **None**, build command **empty**, output directory **`/`**.
3. Deploy. `https://<project>.pages.dev`.

No environment variables are needed — configuration is in `js/config.js` (it contains only public values).

---

## 6. Notes and limits

- **Audio formats:** browsers play MP3, WAV, M4A/AAC, OGG and FLAC (Safari's FLAC support is limited). MP3 is the safest default.
- **File size:** keep individual tracks well under GitHub's 100 MB file limit; WAV albums can get large, so 320 kbps MP3 is usually the better trade-off.
- **Covers:** square images look best (the UI crops to a square). About 1000×1000 px is plenty.
- **Track durations** are read from the audio files in the background and cached in the browser; they appear a moment after the page loads.
- **Search, library filters and shuffle** are all client-side.
- If the catalogue shows an error, check that `schema.sql` ran, the URL/key are correct, and that the `anon` role still has `select` on `releases` and `stream_counts`.
- "Could not play" means the file path in the release no longer matches the repo, or the repo isn't public.
- A save error mentioning row level security means the signed-in email isn't in `admin_emails`, or the session hasn't verified its 6-digit code.
- An artist page with no releases means no release uses that artist name exactly — check spelling and capitalisation; the page matches on `slugify(name)`.
- A weekly number that looks low right after the schema update is normal: the rolling window only knows the days recorded since `stream_daily` exists, so early on it covers just those days.
- If you lose your authenticator, remove the TOTP factor in Supabase → Authentication → Users → Multi-factor and sign in again to re-enroll.

---

## Credits

Demo cover art and demo audio are bundled placeholders so the site is usable before you connect anything. Replace them by adding your own files to the media repository — the demo data disappears as soon as Supabase is configured.
