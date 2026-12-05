/**
 * pineMusic configuration
 * ------------------------------------------------------------------
 * Fill these in and the site goes live. Nothing here is a secret in
 * the "password" sense, but the anon key is public by design: it can
 * only read the catalogue and bump stream counters. Admin writes are
 * protected by Supabase Auth + row level security (see supabase/schema.sql).
 */

export const CONFIG = {
  /** Shown in the player, sidebar and page titles. */
  siteName: "pineMusic",
  artistName: "pineMusic",

  /**
   * The separate GitHub repository where your music files live.
   * This is NOT the repository of this website. Create a second, public
   * repo (for example "pinemusic-media") and paste its normal web link:
   *
   *   mediaRepoUrl: "https://github.com/pineMusic/pinemusic-media"
   *
   * Inside that repo, put your files in these folders:
   *   covers/   01-timberline.jpg          (.jpg .png .webp .avif .gif)
   *   music/    01 - Timberline.mp3        (.mp3 .wav .m4a .ogg .flac)
   *   visuals/  timberline.mp4             (optional now-playing video/image)
   *
   * Leave it empty to use the built-in demo catalogue.
   */
  mediaRepoUrl: "https://github.com/pineMusic/pinemusic-media",

  /**
   * Optional branch override. Blank = the repository's default branch.
   * You can also point mediaRepoUrl straight at a branch:
   *   https://github.com/you/pinemusic-media/tree/main
   */
  mediaBranch: "",

  /**
   * Supabase is the free database that stores releases, your admin login
   * and the global stream counts. Create a project at supabase.com, run
   * supabase/schema.sql, then paste the Project URL here:
   *   "https://abcdefghijkl.supabase.co"
   */
  supabaseUrl: "https://bndjtljsdpyvouencdyz.supabase.co",

  /** Supabase "anon" / publishable key (Project settings -> API). Public by design. */
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJuZGp0bGpzZHB5dm91ZW5jZHl6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0MjQ5MDYsImV4cCI6MjExMjAwMDkwNn0.Szv8TcK8huo4aGjjMqr8NpJobwgb3ygkxyd7fAjGFPk",

  /**
   * A stream is counted once per playback after this many seconds
   * (or halfway through tracks shorter than twice this length).
   */
  streamAfterSeconds: 20,
};
