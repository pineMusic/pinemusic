import { safeStorage, saveStorage } from "./lib.js";

/** Used until a real Supabase project and media repo are configured. */
export const DEMO_RELEASES = [
  {
    id: "timberline",
    title: "Timberline",
    artist: "pineMusic",
    type: "album",
    year: 2025,
    released_on: "2025-09-19",
    cover: "assets/covers/ridge.jpg",
    description:
      "Four long walks above the fog line. Recorded with a single microphone, a borrowed tape delay and a lot of patience.",
    tracks: [
      { path: "assets/demo-audio/timberline.mp3", title: "Timberline" },
      { path: "assets/demo-audio/first-light.mp3", title: "First Light" },
      { path: "assets/demo-audio/cabin-window.mp3", title: "Cabin Window" },
      { path: "assets/demo-audio/thaw.mp3", title: "Thaw" },
    ],
    created_at: "2025-09-19T09:00:00Z",
  },
  {
    id: "frostline",
    title: "Frostline",
    artist: "pineMusic",
    type: "ep",
    year: 2026,
    released_on: "2026-01-16",
    cover: "assets/covers/frost.jpg",
    description: "Two cold pieces written in a cabin with no heating and one very good lamp.",
    tracks: [
      { path: "assets/demo-audio/frostline.mp3", title: "Frostline" },
      { path: "assets/demo-audio/night-watch.mp3", title: "Night Watch" },
    ],
    created_at: "2026-01-16T09:00:00Z",
  },
  {
    id: "amber-static",
    title: "Amber Static",
    artist: "pineMusic",
    type: "single",
    year: 2026,
    released_on: "2026-03-06",
    cover: "assets/covers/amber.jpg",
    visual: "assets/demo-visuals/amber.mp4",
    description: "A late-summer drone that never quite resolves.",
    tracks: [{ path: "assets/demo-audio/amber-static.mp3", title: "Amber Static" }],
    created_at: "2026-03-06T09:00:00Z",
  },
  {
    id: "moonlit-ridge",
    title: "Moonlit Ridge",
    artist: "pineMusic",
    type: "single",
    year: 2025,
    released_on: "2025-11-28",
    cover: "assets/covers/moonlit.jpg",
    visual: "assets/demo-visuals/moonlit.mp4",
    description: "One take, one microphone, one very bright moon.",
    tracks: [{ path: "assets/demo-audio/moonlit-ridge.mp3", title: "Moonlit Ridge" }],
    created_at: "2025-11-28T09:00:00Z",
  },
];

export const DEMO_ARTISTS = [
  {
    id: "pinemusic",
    name: "pineMusic",
    bio: "One person, a cabin, a tape machine and a habit of walking out into the fog at 5am. Every release is recorded in the same room and mixed at night.",
    image: "assets/artists/pinemusic.jpg",
    links: [
      { label: "Bandcamp", url: "https://bandcamp.com" },
      { label: "Instagram", url: "https://instagram.com" },
    ],
  },
];

const DEMO_SEED = {
  "timberline::assets/demo-audio/timberline.mp3": 4821,
  "timberline::assets/demo-audio/first-light.mp3": 3176,
  "timberline::assets/demo-audio/cabin-window.mp3": 2044,
  "timberline::assets/demo-audio/thaw.mp3": 1577,
  "frostline::assets/demo-audio/frostline.mp3": 2390,
  "frostline::assets/demo-audio/night-watch.mp3": 1188,
  "amber-static::assets/demo-audio/amber-static.mp3": 6032,
  "moonlit-ridge::assets/demo-audio/moonlit-ridge.mp3": 1745,
};

const DEMO_KEY = "pinemusic.demo.streams.v1";

export function loadDemoStreams() {
  const stored = safeStorage(localStorage, DEMO_KEY, null);
  if (stored && typeof stored === "object") return { ...stored };
  saveStorage(localStorage, DEMO_KEY, DEMO_SEED);
  return { ...DEMO_SEED };
}

export function saveDemoStreams(streams) {
  saveStorage(localStorage, DEMO_KEY, streams);
}
