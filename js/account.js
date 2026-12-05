import { db } from "./db.js";

/**
 * Listener accounts: email + password, used only for private playlists.
 * Nothing here can publish music; that stays behind the master login.
 */
export const account = {
  session: null,
  playlists: [],
  tracks: new Map(),
  loading: false,
  listeners: new Set(),

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  },

  emit() {
    for (const listener of this.listeners) listener(this);
  },

  get signedIn() {
    return Boolean(this.session?.access_token);
  },

  get email() {
    return this.session?.email || "";
  },

  async init() {
    this.session = db.getSession();
    if (!this.session) return this;
    this.session = await db.ensureSession().catch(() => null);
    if (this.session) {
      this.keepAlive();
      await this.loadPlaylists().catch(() => {});
    }
    this.emit();
    return this;
  },

  /** Tokens last an hour; renew quietly so playlist edits keep working. */
  keepAlive() {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = setInterval(() => {
      if (document.hidden || !this.signedIn) return;
      db.ensureSession()
        .then((session) => {
          if (session) this.session = session;
        })
        .catch(() => {});
    }, 5 * 60 * 1000);
  },

  stopKeepAlive() {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = null;
  },

  async signIn(email, password) {
    this.session = await db.signIn(email, password);
    this.keepAlive();
    await this.loadPlaylists();
    this.emit();
    return this.session;
  },

  async signUp(email, password) {
    const result = await db.signUp(email, password);
    if (result?.needsConfirmation) return result;
    this.session = result;
    this.keepAlive();
    await this.loadPlaylists().catch(() => {});
    this.emit();
    return result;
  },

  async signOut() {
    this.stopKeepAlive();
    await db.signOut();
    this.session = null;
    this.playlists = [];
    this.tracks = new Map();
    this.emit();
  },

  async loadPlaylists() {
    if (!this.signedIn) return;
    this.loading = true;
    try {
      this.playlists = await db.listPlaylists();
      // Liked Songs is created once per account and cannot be deleted.
      if (!this.playlists.some((playlist) => playlist.is_liked)) {
        const liked = await db.createPlaylist("Liked Songs", true).catch(() => null);
        if (liked) this.playlists.push(liked);
      }
      const entries = await Promise.all(
        this.playlists.map((playlist) =>
          db.listPlaylistTracks(playlist.id).then((tracks) => [playlist.id, tracks]),
        ),
      );
      this.tracks = new Map(entries);
    } finally {
      this.loading = false;
      this.emit();
    }
  },

  playlist(id) {
    return this.playlists.find((playlist) => playlist.id === id) || null;
  },

  likedPlaylist() {
    return this.playlists.find((playlist) => playlist.is_liked) || null;
  },

  isLiked(releaseId, trackPath) {
    const liked = this.likedPlaylist();
    if (!liked) return false;
    return this.tracksFor(liked.id).some(
      (track) => track.track_path === trackPath && (track.release_id || "") === (releaseId || ""),
    );
  },

  /** Add or remove a track from Liked Songs. */
  async toggleLike(track) {
    const liked = this.likedPlaylist();
    if (!liked) throw new Error("Liked Songs is still loading. Try again.");
    const existing = this.tracksFor(liked.id).find(
      (row) => row.track_path === track.path && (row.release_id || "") === (track.releaseId || ""),
    );
    if (existing) await this.removeTrack(existing.id, liked.id);
    else await this.addTrack(liked.id, track);
    return !existing;
  },

  tracksFor(id) {
    return this.tracks.get(id) || [];
  },

  async createPlaylist(title) {
    const name = String(title || "").trim();
    if (!name) throw new Error("Give the playlist a name.");
    const playlist = await db.createPlaylist(name);
    await this.loadPlaylists();
    return playlist;
  },

  async deletePlaylist(id) {
    if (this.playlist(id)?.is_liked) throw new Error("Liked Songs cannot be deleted.");
    await db.deletePlaylist(id);
    this.playlists = this.playlists.filter((playlist) => playlist.id !== id);
    this.tracks.delete(id);
    this.emit();
  },

  async addTrack(playlistId, track) {
    await db.addPlaylistTrack(playlistId, track);
    const tracks = await db.listPlaylistTracks(playlistId);
    this.tracks.set(playlistId, tracks);
    this.emit();
  },

  async removeTrack(trackId, playlistId) {
    await db.removePlaylistTrack(trackId);
    const tracks = await db.listPlaylistTracks(playlistId);
    this.tracks.set(playlistId, tracks);
    this.emit();
  },
};
