import { CONFIG } from "./config.js";
import { toast } from "./lib.js";

/** Audio queue, transport controls and stream counting. */
export class Player {
  constructor(audio, { onCount } = {}) {
    this.audio = audio;
    this.onCount = onCount;
    this.items = [];
    this.index = -1;
    this.playing = false;
    this.loading = false;
    this.shuffle = false;
    this.repeat = "off";
    this.counted = false;
    this.listeners = new Set();
    this.lastSecond = -1;
    this.audio.volume = 0.8;
    this.bind();
  }

  get current() {
    return this.items[this.index] || null;
  }

  get duration() {
    const value = this.audio.duration;
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  get currentTime() {
    return Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit() {
    for (const listener of this.listeners) listener(this);
  }

  bind() {
    const audio = this.audio;

    audio.addEventListener("timeupdate", () => {
      const second = Math.floor(this.currentTime);
      if (second === this.lastSecond) return;
      this.lastSecond = second;
      this.checkThreshold();
      this.emit();
    });

    audio.addEventListener("durationchange", () => this.emit());
    audio.addEventListener("loadedmetadata", () => {
      this.loading = false;
      this.emit();
    });
    audio.addEventListener("play", () => {
      this.playing = true;
      this.emit();
    });
    audio.addEventListener("pause", () => {
      this.playing = false;
      this.emit();
    });
    audio.addEventListener("waiting", () => {
      this.loading = true;
      this.emit();
    });
    audio.addEventListener("playing", () => {
      this.loading = false;
      this.playing = true;
      this.emit();
    });
    audio.addEventListener("ended", () => this.handleEnded());
    audio.addEventListener("error", () => {
      const item = this.current;
      if (!item) return;
      this.playing = false;
      this.loading = false;
      this.emit();
      toast(`Could not play "${item.title}". Check that the file is in the music folder.`, "error");
    });
  }

  setQueue(items, startIndex = 0) {
    this.items = items;
    this.index = Math.min(Math.max(startIndex, 0), Math.max(items.length - 1, 0));
    this.counted = false;
    this.lastSecond = -1;
    this.loadCurrent(true);
  }

  loadCurrent(autoplay) {
    const item = this.current;
    if (!item) return;
    this.audio.src = item.url;
    try {
      this.audio.currentTime = 0;
    } catch {
      /* some browsers need metadata first */
    }
    if (autoplay) this.play();
    else this.audio.load();
    this.emit();
  }

  play() {
    const result = this.audio.play();
    if (result?.catch) {
      result.catch(() => {
        this.playing = false;
        this.loading = false;
        this.emit();
      });
    }
  }

  pause() {
    this.audio.pause();
  }

  toggle() {
    if (!this.current) return;
    if (this.audio.paused) this.play();
    else this.pause();
  }

  next({ auto = false } = {}) {
    if (!this.items.length) return;
    if (this.repeat === "one" && auto) {
      this.audio.currentTime = 0;
      this.play();
      return;
    }
    let index;
    if (this.shuffle && this.items.length > 1) {
      do {
        index = Math.floor(Math.random() * this.items.length);
      } while (index === this.index);
    } else {
      index = this.index + 1;
    }

    if (index >= this.items.length) {
      if (auto && this.repeat !== "all") {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.playing = false;
        this.emit();
        return;
      }
      index = 0;
    }
    this.index = index;
    this.counted = false;
    this.lastSecond = -1;
    this.loadCurrent(true);
  }

  prev() {
    if (!this.items.length) return;
    if (this.currentTime > 3.5) {
      this.audio.currentTime = 0;
      this.emit();
      return;
    }
    this.index = (this.index - 1 + this.items.length) % this.items.length;
    this.counted = false;
    this.lastSecond = -1;
    this.loadCurrent(true);
  }

  seek(fraction) {
    if (!this.duration) return;
    this.audio.currentTime = Math.min(Math.max(fraction, 0), 0.999) * this.duration;
    this.emit();
  }

  setVolume(value) {
    this.audio.volume = Math.min(Math.max(value, 0), 1);
    this.emit();
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    this.emit();
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    this.emit();
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    this.emit();
  }

  checkThreshold() {
    const item = this.current;
    if (!item || this.counted) return;
    const threshold = this.duration > 0
      ? Math.min(CONFIG.streamAfterSeconds, Math.max(5, this.duration / 2))
      : CONFIG.streamAfterSeconds;
    if (this.currentTime < threshold) return;
    this.counted = true;
    this.onCount?.(item);
  }

  handleEnded() {
    if (this.repeat === "one") {
      this.audio.currentTime = 0;
      this.play();
      return;
    }
    this.next({ auto: true });
  }
}
