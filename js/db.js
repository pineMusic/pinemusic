import { CONFIG } from "./config.js";
import { safeStorage, saveStorage } from "./lib.js";

const SESSION_KEY = "pinemusic.admin.session";

function baseUrl() {
  return String(CONFIG.supabaseUrl || "").replace(/\/+$/, "");
}

function anonKey() {
  return CONFIG.supabaseAnonKey || "";
}

function sessionExpiry(session) {
  if (session?.expires_at) return Number(session.expires_at) || 0;
  const exp = Number(decodeJwt(session?.access_token || "").exp);
  return exp ? exp * 1000 : 0;
}

function readSession() {
  const session = safeStorage(localStorage, SESSION_KEY, null);
  if (!session?.access_token) return null;
  return session;
}

function writeSession(session) {
  if (!session) localStorage.removeItem(SESSION_KEY);
  else saveStorage(localStorage, SESSION_KEY, session);
}

/** One refresh at a time: parallel calls must not rotate the refresh token twice. */
let refreshInFlight = null;

async function errorMessage(response) {
  try {
    const body = await response.json();
    return body?.msg || body?.message || body?.error_description || body?.hint || `Request failed (${response.status})`;
  } catch {
    return `Request failed (${response.status})`;
  }
}

function decodeJwt(token) {
  try {
    const payload = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload));
  } catch {
    return {};
  }
}

async function authRequest(method, path, { body, token } = {}) {
  if (!db.configured) throw new Error("Supabase is not configured yet.");
  const response = await fetch(`${baseUrl()}/auth/v1/${path}`, {
    method,
    headers: {
      apikey: anonKey(),
      Authorization: `Bearer ${token || readSession()?.access_token || anonKey()}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await errorMessage(response));
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function rest(path, { method = "GET", body, prefer, token, retry = true } = {}) {
  if (!db.configured) throw new Error("Supabase is not configured yet.");
  const session = readSession();
  const bearer = token || session?.access_token || anonKey();
  const response = await fetch(`${baseUrl()}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: anonKey(),
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Access tokens last an hour. Renew once and replay the request instead of
  // failing a save that was started after a long editing session.
  if (response.status === 401 && retry && !token && session?.refresh_token) {
    const next = await db.refreshSession().catch(() => null);
    if (!next?.access_token) throw new Error("Your session expired. Sign in again to continue.");
    return rest(path, { method, body, prefer, retry: false });
  }
  if (!response.ok) throw new Error(await errorMessage(response));
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function performRefresh() {
  const session = readSession();
  if (!session?.refresh_token) {
    writeSession(null);
    return null;
  }
  const response = await fetch(`${baseUrl()}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: anonKey(), "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  });
  if (!response.ok) {
    // Only a rejected token means signed out; a server hiccup must keep the session.
    if (response.status < 500 && response.status !== 429) writeSession(null);
    return null;
  }
  const data = await response.json();
  if (!data?.access_token) return null;
  const next = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || session.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
    email: data.user?.email || session.email,
    user_id: data.user?.id || session.user_id,
  };
  writeSession(next);
  return next;
}

export const db = {
  get configured() {
    return Boolean(baseUrl() && anonKey());
  },

  getSession() {
    return readSession();
  },

  /** Authenticator assurance level from the access token: "aal1" or "aal2". */
  tokenLevel(token) {
    return decodeJwt(token || readSession()?.access_token || "").aal || "aal1";
  },

  /**
   * TOTP factors on the signed-in account (requires a valid session).
   * Current GoTrue returns 405 for GET /factors; the same list is exposed
   * as `factors` on the user object, so read it from there.
   */
  async listFactors() {
    const user = await authRequest("GET", "user");
    return Array.isArray(user?.factors) ? user.factors : [];
  },

  async enrollTotp() {
    return authRequest("POST", "factors", {
      body: { factor_type: "totp", friendly_name: "pineMusic master login" },
    });
  },

  /** Removes an unverified factor (GoTrue refuses verified ones). */
  async deleteFactor(factorId) {
    return authRequest("DELETE", `factors/${encodeURIComponent(factorId)}`);
  },

  async challengeFactor(factorId) {
    return authRequest("POST", `factors/${encodeURIComponent(factorId)}/challenge`, { body: {} });
  },

  /** Verify a 6-digit code. On success the returned session is at aal2. */
  async verifyFactor(factorId, challengeId, code) {
    const data = await authRequest("POST", `factors/${encodeURIComponent(factorId)}/verify`, {
      body: { challenge_id: challengeId, code },
    });
    if (!data?.access_token) return data;
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      email: data.user?.email || readSession()?.email,
      user_id: data.user?.id || readSession()?.user_id,
    };
    writeSession(session);
    return session;
  },

  /** Refresh the access token shortly before it expires, so long sessions stay signed in. */
  async ensureSession() {
    const session = readSession();
    if (!session) return null;
    if (sessionExpiry(session) - Date.now() > 5 * 60_000) return session;
    return this.refreshSession();
  },

  /** Exchange the refresh token for a new access token, even if the stored expiry still looks valid. */
  async refreshSession() {
    if (!refreshInFlight) {
      refreshInFlight = performRefresh().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  },

  async signIn(email, password) {
    if (!db.configured) throw new Error("Add your Supabase URL and anon key to js/config.js first.");
    const response = await fetch(`${baseUrl()}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!response.ok) {
      const message = await errorMessage(response);
      throw new Error(/invalid/i.test(message) ? "Wrong email or password." : message);
    }
    const data = await response.json();
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      email: data.user?.email || email,
      user_id: data.user?.id,
    };
    writeSession(session);
    return session;
  },

  async signOut() {
    const session = readSession();
    writeSession(null);
    if (!session?.access_token || !db.configured) return;
    try {
      await fetch(`${baseUrl()}/auth/v1/logout`, {
        method: "POST",
        headers: { apikey: anonKey(), Authorization: `Bearer ${session.access_token}` },
      });
    } catch {
      /* signing out locally is enough */
    }
  },

  /** Listener sign-up. Returns a session, or { needsConfirmation: true }. */
  async signUp(email, password) {
    if (!db.configured) throw new Error("Supabase is not configured yet.");
    const response = await fetch(`${baseUrl()}/auth/v1/signup`, {
      method: "POST",
      headers: { apikey: anonKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!response.ok) throw new Error(await errorMessage(response));
    const data = await response.json();
    if (!data?.access_token) return { needsConfirmation: true, email };
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      email: data.user?.email || email,
      user_id: data.user?.id,
    };
    writeSession(session);
    return session;
  },

  async listPlaylists() {
    const rows = await rest("playlists?select=id,title,is_liked,is_public,user_id,created_at&order=created_at.asc");
    return Array.isArray(rows) ? rows : [];
  },

  /** One public playlist row, readable by anyone when it is marked public. */
  async getPlaylist(id) {
    const rows = await rest(
      `playlists?id=eq.${encodeURIComponent(id)}&select=id,title,is_liked,is_public,user_id,created_at&limit=1`,
    );
    return rows?.[0] || null;
  },

  async publicPlaylists(userId) {
    const rows = await rest(
      `playlists?select=id,title,is_liked,is_public,user_id,created_at&user_id=eq.${encodeURIComponent(userId)}&is_public=eq.true&order=created_at.asc`,
    );
    return Array.isArray(rows) ? rows : [];
  },

  async setPlaylistPublic(id, isPublic) {
    const rows = await rest(`playlists?id=eq.${encodeURIComponent(id)}&select=id,title,is_liked,is_public,user_id,created_at`, {
      method: "PATCH",
      body: { is_public: Boolean(isPublic), updated_at: new Date().toISOString() },
      prefer: "return=representation",
    });
    return rows?.[0] || null;
  },

  /** The signed-in account's id, taken from the access token. */
  currentUserId() {
    const session = readSession();
    return decodeJwt(session?.access_token || "").sub || session?.user_id || "";
  },

  /** This account's profile row, or null until a username is chosen. */
  async getProfile() {
    const userId = this.currentUserId();
    if (!userId) return null;
    const rows = await rest(
      `profiles?select=user_id,username&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    return rows?.[0] || null;
  },

  /** Case-insensitive lookup for a public profile page. */
  async getProfileByName(username) {
    const rows = await rest(
      `profiles?select=user_id,username&username=ilike.${encodeURIComponent(username)}&limit=1`,
    );
    return rows?.[0] || null;
  },

  async getProfileById(userId) {
    const rows = await rest(
      `profiles?select=user_id,username&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    return rows?.[0] || null;
  },

  async saveProfile(username) {
    const userId = this.currentUserId();
    if (!userId) throw new Error("Sign in again to choose a username.");
    const rows = await rest("profiles?on_conflict=user_id&select=user_id,username", {
      method: "POST",
      body: [{ user_id: userId, username, updated_at: new Date().toISOString() }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || { user_id: userId, username };
  },

  async createPlaylist(title, isLiked = false) {
    const rows = await rest("playlists?select=id,title,is_liked,created_at", {
      method: "POST",
      body: [{ title, is_liked: isLiked }],
      prefer: "return=representation",
    });
    return rows?.[0] || null;
  },

  async deletePlaylist(id) {
    await rest(`playlists?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async listPlaylistTracks(id) {
    const rows = await rest(
      `playlist_tracks?playlist_id=eq.${encodeURIComponent(id)}&select=*&order=position.asc,created_at.asc`,
    );
    return Array.isArray(rows) ? rows : [];
  },

  async addPlaylistTrack(playlistId, track) {
    const existing = await this.listPlaylistTracks(playlistId).catch(() => []);
    const position = existing.length ? Math.max(...existing.map((row) => Number(row.position) || 0)) + 1 : 1;
    const rows = await rest("playlist_tracks?select=*", {
      method: "POST",
      body: [
        {
          playlist_id: playlistId,
          position,
          release_id: track.releaseId || null,
          track_path: track.path,
          title: track.title,
          artist: track.artist || "",
          cover: track.cover || "",
        },
      ],
      prefer: "return=representation",
    });
    return rows?.[0] || null;
  },

  async removePlaylistTrack(id) {
    await rest(`playlist_tracks?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async listGenres() {
    const rows = await rest("genres?select=id,name&order=name.asc");
    return Array.isArray(rows) ? rows : [];
  },

  async saveGenre(id, name) {
    const rows = await rest("genres?on_conflict=id&select=id,name", {
      method: "POST",
      body: [{ id, name }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || { id, name };
  },

  async deleteGenre(id) {
    await rest(`genres?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async listReleases() {
    const rows = await rest("releases?select=*&order=created_at.desc");
    return Array.isArray(rows) ? rows : [];
  },

  async saveRelease(release) {
    const rows = await rest("releases?on_conflict=id&select=*", {
      method: "POST",
      body: [{ ...release, updated_at: new Date().toISOString() }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || release;
  },

  async deleteRelease(id) {
    await rest(`releases?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async listStreams() {
    const rows = await rest("stream_counts?select=release_id,track_path,plays");
    return Array.isArray(rows) ? rows : [];
  },

  /** Rolling 7-day window per track, with the first recorded day. */
  async listWeekStreams() {
    const rows = await rest("track_stream_week?select=release_id,track_path,week_plays,first_day");
    return Array.isArray(rows) ? rows : [];
  },

  /** Global, persistent counter: one row per track, incremented atomically in Postgres. */
  async incrementStream(releaseId, trackPath) {
    return rest("rpc/increment_stream", {
      method: "POST",
      body: { p_release: releaseId, p_track: trackPath },
    });
  },

  /** Site-wide options, stored as { key: value } rows. */
  async getSettings() {
    const rows = await rest("site_settings?select=key,value");
    const settings = {};
    for (const row of Array.isArray(rows) ? rows : []) settings[row.key] = row.value;
    return settings;
  },

  async saveSetting(key, value) {
    const rows = await rest("site_settings?on_conflict=key&select=key,value", {
      method: "POST",
      body: [{ key, value, updated_at: new Date().toISOString() }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || { key, value };
  },

  async listArtists() {
    const rows = await rest("artists?select=*&order=created_at.desc");
    return Array.isArray(rows) ? rows : [];
  },

  async saveArtist(artist) {
    const rows = await rest("artists?on_conflict=id&select=*", {
      method: "POST",
      body: [{ ...artist, updated_at: new Date().toISOString() }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || artist;
  },

  async deleteArtist(id) {
    await rest(`artists?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /** Admin override: set a track's counter to an exact number. */
  async setStream(releaseId, trackPath, plays) {
    const value = Math.max(0, Math.floor(Number(plays) || 0));
    const rows = await rest("stream_counts?on_conflict=release_id,track_path&select=release_id,track_path,plays", {
      method: "POST",
      body: [
        {
          release_id: releaseId,
          track_path: trackPath,
          plays: value,
          updated_at: new Date().toISOString(),
        },
      ],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return rows?.[0] || { release_id: releaseId, track_path: trackPath, plays: value };
  },
};
