import { describe, it, expect, vi, beforeEach } from "vitest";
import { createVersionLoader, readPreference, type Target } from "../../audio/versionLoader";
import { usePlayerStore } from "../../store/playerStore";
import * as eng from "../../audio/engine";
import * as audioCache from "../../audio/audioCache";
import type { Song } from "../../types";

vi.mock("../../audio/engine", () => ({
  getOrCreateCtx: vi.fn(() => ({
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 10 }),
  })),
  clearStemNodes: vi.fn(),
  clearOriginalNode: vi.fn(),
  wireStemNode: vi.fn(),
  wireOriginalNode: vi.fn(),
  getDuration: vi.fn(() => 100),
}));

vi.mock("../../audio/audioCache", () => ({
  fetchWithCache: vi.fn(),
  hasCached: vi.fn(),
}));

const song: Song = { id: "s1", filename: "a.mp3", status: "ready", stems: ["bass", "drums"] };
const original: Target = { kind: "original" };
const slow: Target = { kind: "version", pitch: 2, tempo: 0.5 };
const fast: Target = { kind: "version", pitch: 0, tempo: 1.5 };

let playing: boolean;
let online: boolean;
const transport = {
  isPlaying: () => playing,
  pause: vi.fn(() => {
    playing = false;
  }),
  resume: vi.fn(() => {
    playing = true;
  }),
};
const onSettled = vi.fn();

const makeLoader = () =>
  createVersionLoader({ transport, isOnline: () => online, onSettled });

/** Make fetches hang until the returned function is called. */
const holdFetches = () => {
  const pending: Array<(b: ArrayBuffer) => void> = [];
  vi.mocked(audioCache.fetchWithCache).mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  return () => pending.splice(0).forEach((resolve) => resolve(new ArrayBuffer(0)));
};

const state = () => usePlayerStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  playing = false;
  online = true;
  vi.mocked(audioCache.fetchWithCache).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(audioCache.hasCached).mockResolvedValue(false);
  usePlayerStore.setState({
    activeVersion: { pitch: 0, tempo: 1 },
    isOriginalActive: false,
    isLoading: false,
    pendingTarget: null,
    loadError: null,
    pitch: 0,
    tempo: 100,
    stemVolumes: {},
    stemMuted: {},
  });
});

describe("versionLoader", () => {
  it("loads a version and only then makes it the active one", async () => {
    const release = holdFetches();
    const done = makeLoader().load(song, slow);
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalledTimes(2));
    expect(state().pendingTarget).toEqual(slow);
    expect(state().activeVersion).toEqual({ pitch: 0, tempo: 1 });
    expect(eng.clearStemNodes).not.toHaveBeenCalled();

    release();
    await done;
    expect(audioCache.fetchWithCache).toHaveBeenCalledWith(
      "/api/songs/s1/stems/bass/processed?pitch=2&tempo=0.5",
    );
    expect(eng.wireStemNode).toHaveBeenCalledTimes(2);
    expect(state().activeVersion).toEqual({ pitch: 2, tempo: 0.5 });
    expect([state().pitch, state().tempo]).toEqual([2, 50]);
    expect(state().duration).toBe(50);
    expect(state().pendingTarget).toBeNull();
    expect(state().isLoading).toBe(false);
    expect(readPreference("s1")).toEqual(slow);
    expect(onSettled).toHaveBeenCalled();
  });

  it("loads the original", async () => {
    await makeLoader().load(song, original);
    expect(eng.wireOriginalNode).toHaveBeenCalled();
    expect(state().isOriginalActive).toBe(true);
    expect(readPreference("s1")).toEqual(original);
  });

  it("pauses while loading and resumes if the song was playing", async () => {
    playing = true;
    const release = holdFetches();
    const done = makeLoader().load(song, slow);
    expect(transport.pause).toHaveBeenCalled();
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalled());
    expect(transport.resume).not.toHaveBeenCalled();
    release();
    await done;
    expect(transport.resume).toHaveBeenCalledTimes(1);
  });

  it("does not resume after Stop was pressed during loading", async () => {
    playing = true;
    const release = holdFetches();
    const loader = makeLoader();
    const done = loader.load(song, slow);
    loader.stayPaused();
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalled());
    release();
    await done;
    expect(transport.resume).not.toHaveBeenCalled();
  });

  it("stays paused if the song was paused", async () => {
    await makeLoader().load(song, slow);
    expect(transport.resume).not.toHaveBeenCalled();
  });

  it("keeps the previous version, paused, when loading fails", async () => {
    const loader = makeLoader();
    await loader.load(song, original);
    playing = true;
    vi.mocked(eng.clearOriginalNode).mockClear();
    vi.mocked(audioCache.fetchWithCache).mockRejectedValue(new Error("boom"));
    await loader.load(song, slow);
    expect(state().loadError).toBe("boom");
    expect(state().isOriginalActive).toBe(true);
    expect(eng.clearOriginalNode).not.toHaveBeenCalled();
    expect(transport.resume).not.toHaveBeenCalled();
    expect(readPreference("s1")).toEqual(original);
  });

  it("lets the newest request win and still resumes", async () => {
    playing = true;
    const release = holdFetches();
    const loader = makeLoader();
    const first = loader.load(song, slow);
    const second = loader.load(song, fast);
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalledTimes(4));
    release();
    await Promise.all([first, second]);
    expect(state().activeVersion).toEqual({ pitch: 0, tempo: 1.5 });
    expect(transport.resume).toHaveBeenCalledTimes(1);
  });

  it("choosing the loaded version cancels a pending one", async () => {
    const loader = makeLoader();
    await loader.load(song, original);
    playing = true;
    const release = holdFetches();
    const pending = loader.load(song, slow);
    await loader.load(song, original);
    release();
    await pending;
    expect(state().isOriginalActive).toBe(true);
    expect(state().pendingTarget).toBeNull();
    expect(transport.resume).toHaveBeenCalledTimes(1);
  });

  it("interrupt() abandons loading only when there is something to play instead", async () => {
    const loader = makeLoader();
    let release = holdFetches();
    const initial = loader.load(song, original);
    expect(loader.interrupt()).toBe(false);
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalled());
    release();
    await initial;

    release = holdFetches();
    vi.mocked(audioCache.fetchWithCache).mockClear();
    const next = loader.load(song, slow);
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalled());
    expect(loader.interrupt()).toBe(true);
    release();
    await next;
    expect(state().isOriginalActive).toBe(true);
    expect(state().isLoading).toBe(false);
  });

  it("reset() abandons loading and invalidates earlier tokens", async () => {
    const loader = makeLoader();
    const token = loader.reset();
    const release = holdFetches();
    const done = loader.load(song, slow);
    expect(loader.isCurrent(token)).toBe(false);
    await vi.waitFor(() => expect(audioCache.fetchWithCache).toHaveBeenCalled());
    loader.reset();
    release();
    await done;
    expect(eng.wireStemNode).not.toHaveBeenCalled();
    expect(state().isLoading).toBe(false);
  });

  it("refuses an uncached version while offline", async () => {
    online = false;
    await makeLoader().load(song, slow);
    expect(state().loadError).toMatch(/not available offline/);
    expect(audioCache.fetchWithCache).not.toHaveBeenCalled();
  });
});
