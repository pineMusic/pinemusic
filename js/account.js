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
    if (this.session) await this.loadPlaylists().catch(() => {});
    this.emit();
    return this;
  },

  async signIn(email, password) {
    this.session = await db.signIn(email, password);
    await this.loadPlaylists();
    this.emit();
    return this.session;
  },

  async signUp(email, password) {
    const result = await db.signUp(email, password);
    if (result?.needsConfirmation) return result;
    this.session = result;
    await this.loadPlaylists().catch(() => {});
    this.emit();
    return result;
  },

  async signOut() {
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
