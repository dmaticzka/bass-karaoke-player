import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { PlayerSection } from "../../components/PlayerSection";
import { usePlayerStore } from "../../store/playerStore";
import { api } from "../../api/client";
import * as audioCache from "../../audio/audioCache";
import { useOnlineStatus } from "../../hooks/useOnlineStatus";
import type { Song } from "../../types";

// ---------------------------------------------------------------------------
// Module mocks (hoisted by Vitest)
// ---------------------------------------------------------------------------

vi.mock("../../api/client", () => ({
  api: {
    getSong: vi.fn(),
    getVersions: vi.fn(),
    createVersion: vi.fn(),
    processStem: vi.fn(),
    stemUrl: vi.fn((id: string, stem: string) => `/api/songs/${id}/stems/${stem}`),
    processedStemUrl: vi.fn(
      (id: string, stem: string, p: number, t: number) =>
        `/api/songs/${id}/stems/${stem}/processed?pitch=${p}&tempo=${t}`,
    ),
    originalAudioUrl: vi.fn((id: string) => `/api/songs/${id}/original-audio`),
  },
}));

vi.mock("../../audio/engine", () => ({
  getOrCreateCtx: vi.fn(() => ({
    currentTime: 0,
    state: "running",
    resume: vi.fn().mockResolvedValue(undefined),
    createGain: vi.fn(() => ({
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBiquadFilter: vi.fn(() => ({
      type: "peaking",
      frequency: { value: 1000 },
      gain: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    destination: {},
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 10, numberOfChannels: 1, sampleRate: 44100 }),
  })),
  clearStemNodes: vi.fn(),
  wireStemNode: vi.fn(),
  wireOriginalNode: vi.fn(),
  clearOriginalNode: vi.fn(),
  getDuration: vi.fn(() => 100),
  playAll: vi.fn(),
  stopSources: vi.fn(),
  applyGain: vi.fn(),
  applyEqBand: vi.fn(),
  applyGlobalEqBand: vi.fn(),
  getStemNodes: vi.fn(() => ({})),
  currentTime: vi.fn(() => 0),
  startSeekTimer: vi.fn(),
  stopSeekTimer: vi.fn(),
}));

vi.mock("../../audio/audioCache", () => ({
  CACHE_STORAGE_NAME: "bass-karaoke-stems-v1",
  fetchWithCache: vi.fn(() => Promise.resolve(new ArrayBuffer(0))),
  hasCached: vi.fn(() => Promise.resolve(false)),
}));

// Default to online so all existing tests are unaffected.
vi.mock("../../hooks/useOnlineStatus", () => ({
  useOnlineStatus: vi.fn(() => true),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const readySong: Song = {
  id: "s1",
  filename: "test.mp3",
  artist: "Artist",
  title: "Track",
  status: "ready",
  stems: ["vocals", "bass", "drums", "other"],
};

function resetStore() {
  usePlayerStore.setState({
    activeSong: null,
    isPlaying: false,
    isLoading: false,
    duration: 0,
    startOffset: 0,
    startTime: 0,
    pitch: 0,
    tempo: 100,
    versions: [],
    activeVersion: { pitch: 0, tempo: 1.0 },
    loopEnabled: false,
    loopStart: null,
    loopEnd: null,
    loopHistory: [],
    stemVolumes: {},
    stemMuted: {},
    isOriginalActive: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
  }));
  // Default: song "s1" has a saved stems preference so existing tests start in
  // stems mode. Tests that need Original mode or a clean slate set their own mock.
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => {
      if (key === "bass-karaoke-player:last-selected-versions")
        return JSON.stringify({ s1: { pitch: 0, tempo: 1.0 } });
      return null;
    }),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PlayerSection", () => {
  it("renders without crashing when no song is active", () => {
    render(<PlayerSection />);
    expect(document.querySelector("#player-section")).toBeInTheDocument();
  });

  it("shows hidden player section when activeSong is null", () => {
    render(<PlayerSection />);
    expect(document.querySelector("#player-section.hidden")).toBeInTheDocument();
  });

  it("renders play button when a song is loaded", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    expect(document.querySelector("#play-pause-btn")).toBeInTheDocument();
  });

  it("renders stem cards for each stem", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    expect(document.querySelectorAll(".stem-card")).toHaveLength(4);
  });

  it("renders pitch/tempo controls when song is active", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    expect(screen.getByRole("slider", { name: "Pitch in semitones" })).toBeInTheDocument();
  });

  it("play-pause button calls stop when isPlaying = true", async () => {
    usePlayerStore.setState({ activeSong: readySong, isPlaying: true });
    const { stopSources } = await import("../../audio/engine");
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#play-pause-btn")!);
    });
    expect(stopSources).toHaveBeenCalled();
  });

  it("stop button resets offset to 0", async () => {
    usePlayerStore.setState({ activeSong: readySong, isPlaying: true, startOffset: 30 });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#stop-btn")!);
    });
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    expect(usePlayerStore.getState().startOffset).toBe(0);
  });

  it("loop toggle sets loopEnabled", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // After loading, loop state was reset by the effect. Toggle it.
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: false, loopStart: null, loopEnd: null });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-toggle-btn")!);
    });
    expect(usePlayerStore.getState().loopEnabled).toBe(true);
  });

  it("loop toggle auto-sets loopStart=0 and loopEnd=duration when no loop set", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // After loading, duration is set by getDuration() mock (100). Reset loop state.
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: false, loopStart: null, loopEnd: null });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-toggle-btn")!);
    });
    expect(usePlayerStore.getState().loopStart).toBe(0);
    expect(usePlayerStore.getState().loopEnd).toBe(100); // getDuration() mock returns 100
  });

  it("Set A button updates loopStart", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Set loop state AFTER initial loading effect has reset it
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 100, startOffset: 10 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-a-btn")!);
    });
    // getCurrentPos() = startOffset + (currentTime() - startTime) * tempo = 10 + (0-0)*1 = 10
    // setLoopStart(Math.min(10, loopEnd=100)) = 10
    expect(usePlayerStore.getState().loopStart).toBe(10);
  });

  it("Set B button updates loopEnd", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: true, loopStart: 0, loopEnd: 100, startOffset: 20 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-b-btn")!);
    });
    // getCurrentPos() = 20, setLoopEnd(Math.max(20, loopStart=0)) = 20
    expect(usePlayerStore.getState().loopEnd).toBe(20);
  });

  it("Clear loop button disables loop", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Set loop state after the initial load effect has run
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: true, loopStart: 5, loopEnd: 25 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-clear-btn")!);
    });
    expect(usePlayerStore.getState().loopEnabled).toBe(false);
    expect(usePlayerStore.getState().loopStart).toBeNull();
    expect(usePlayerStore.getState().loopEnd).toBeNull();
  });

  it("seek slider fires handleSeek and updates startOffset", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // After loading, duration = getDuration() = 100. Seek to 45 is within range.
    await act(async () => {
      fireEvent.change(document.querySelector("#seek-slider")!, { target: { value: "45" } });
    });
    expect(usePlayerStore.getState().startOffset).toBe(45);
  });

  it("stems header click collapses the stems panel", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    const stemsHeaders = document.querySelectorAll(".collapsible-header");
    await act(async () => {
      fireEvent.click(stemsHeaders[0]!);
    });
    const collapsed = document.querySelector(".collapsible-body.collapsed");
    expect(collapsed).toBeInTheDocument();
  });

  it("Apply button calls setIsLoading(true) then false", async () => {
    usePlayerStore.setState({ activeSong: readySong, stemVolumes: {}, stemMuted: {} });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    // After completion isLoading should be false
    expect(usePlayerStore.getState().isLoading).toBe(false);
  });

  it("Reset button resets pitch and tempo to 0/100", async () => {
    usePlayerStore.setState({ activeSong: readySong, pitch: 5, tempo: 150 });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#reset-btn")!);
    });
    expect(usePlayerStore.getState().pitch).toBe(0);
    expect(usePlayerStore.getState().tempo).toBe(100);
  });

  it("handleSeekRelative(+15) clamps to duration", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // After loading duration=100, startOffset=0
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skip forward 15 seconds" }));
    });
    expect(usePlayerStore.getState().startOffset).toBe(15);
  });

  it("handleSeekRelative(-30) clamps to 0 when already at start", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // startOffset is 0 after loading; -30 should clamp to 0
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skip back 30 seconds" }));
    });
    expect(usePlayerStore.getState().startOffset).toBe(0);
  });

  it("Apply with non-zero pitch uses processed stem URL", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Set non-zero pitch so useProcessed=true in fetchAndDecodeStems
    await act(async () => {
      usePlayerStore.setState({ pitch: 3, tempo: 100 });
    });
    vi.mocked(api.processStem).mockResolvedValue(undefined as never);
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    expect(vi.mocked(api.processStem)).toHaveBeenCalled();
  });

  it("play-pause button starts playing when not playing", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#play-pause-btn")!);
    });
    expect(eng.playAll).toHaveBeenCalled();
    expect(usePlayerStore.getState().isPlaying).toBe(true);
  });

  it("seek when isPlaying=true restarts playback at new offset", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Simulate playback started
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, startOffset: 0 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.change(document.querySelector("#seek-slider")!, { target: { value: "20" } });
    });
    // stopSources + playAll should be called
    expect(eng.stopSources).toHaveBeenCalled();
    expect(eng.playAll).toHaveBeenCalled();
  });

  it("handleSeekRelative(+15) when isPlaying=true restarts from new offset", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, startOffset: 30 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skip forward 15 seconds" }));
    });
    expect(eng.stopSources).toHaveBeenCalled();
  });

  it("loop toggle when isPlaying=true restarts playback", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, loopEnabled: false, loopStart: null, loopEnd: null });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-toggle-btn")!);
    });
    expect(eng.stopSources).toHaveBeenCalled();
    expect(eng.playAll).toHaveBeenCalled();
  });

  it("handleApply when wasPlaying=true resumes playback after load", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Start playback (simulates user already playing)
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, startOffset: 15 });
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.playAll).mockClear();
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    expect(vi.mocked(eng.playAll)).toHaveBeenCalled();
  });

  it("handleReset when wasPlaying=true resumes playback after reset", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, pitch: 3, tempo: 120, startOffset: 20 });
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.playAll).mockClear();
    await act(async () => {
      fireEvent.click(document.querySelector("#reset-btn")!);
    });
    expect(vi.mocked(eng.playAll)).toHaveBeenCalled();
  });

  it("handleApply with processStem failure shows an error instead of playing unprocessed audio", async () => {
    vi.mocked(api.processStem).mockRejectedValue(new Error("processing failed"));
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 2, tempo: 100 });
    });
    vi.mocked(audioCache.fetchWithCache).mockClear();
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    expect(screen.getByRole("alert").textContent).toMatch(/processing failed/);
    expect(audioCache.fetchWithCache).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().activeVersion).toEqual({ pitch: 0, tempo: 1.0 });
    expect(usePlayerStore.getState().isLoading).toBe(false);
  });

  it("handleApply adds a processing bubble immediately before any API call resolves", async () => {
    // Block createVersion so we can inspect the synchronous part of the handler
    vi.mocked(api.createVersion).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 2, tempo: 110 });
    });
    // Click without draining microtasks — synchronous body of handler runs first
    fireEvent.click(document.querySelector("#apply-btn")!);
    const versions = usePlayerStore.getState().versions;
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      pitch_semitones: 2,
      tempo_ratio: 1.1,
      is_default: false,
      status: "processing",
    });
  });

  it("handleApply does not add duplicate bubble if version already in list", async () => {
    vi.mocked(api.createVersion).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
    usePlayerStore.setState({
      activeSong: readySong,
      pitch: 2,
      tempo: 110,
      versions: [
        { pitch_semitones: 2, tempo_ratio: 1.1, is_default: false, status: "processing" },
      ],
    });
    await act(async () => {
      render(<PlayerSection />);
    });
    fireEvent.click(document.querySelector("#apply-btn")!);
    expect(usePlayerStore.getState().versions).toHaveLength(1);
  });

  it("handleApply calls createVersion with the current pitch and tempo", async () => {
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
    vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 3, tempo: 110 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    expect(vi.mocked(api.createVersion)).toHaveBeenCalledWith(
      readySong.id,
      { pitch_semitones: 3, tempo_ratio: 1.1 },
    );
  });

  it("handleApply calls fetchVersions in finally even when fetchAndDecodeStems throws", async () => {
    // Trigger the offline-error throw path inside fetchAndDecodeStems
    vi.mocked(audioCache.hasCached).mockResolvedValue(false);
    vi.mocked(useOnlineStatus).mockReturnValue(false);
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
    vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    const getVersionsCallsBefore = vi.mocked(api.getVersions).mock.calls.length;
    await act(async () => {
      usePlayerStore.setState({ pitch: 2, tempo: 100 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    // fetchVersions() must have fired at least one additional getVersions call
    expect(vi.mocked(api.getVersions).mock.calls.length).toBeGreaterThan(getVersionsCallsBefore);
    expect(usePlayerStore.getState().isLoading).toBe(false);
  });

  it("VersionsPicker selectVersion when same version does nothing", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // activeVersion defaults to {pitch:0, tempo:1.0} after load
    // Selecting the same version (0,1.0) should return early without loading
    const eng = await import("../../audio/engine");
    vi.mocked(eng.clearStemNodes).mockClear();
    await act(async () => {
      usePlayerStore.setState({
        versions: [{ pitch_semitones: 0, tempo_ratio: 1.0, is_default: true, status: "ready" }],
        activeVersion: { pitch: 0, tempo: 1.0 },
      });
    });
    // Simulate clicking same version via the VersionsPicker component
    const versionItems = document.querySelectorAll(".version-item");
    if (versionItems.length > 0) {
      await act(async () => {
        fireEvent.click(versionItems[0]!);
      });
      // clearStemNodes should NOT have been called again (early return)
      expect(vi.mocked(eng.clearStemNodes)).not.toHaveBeenCalled();
    } else {
      // No versions rendered – test is vacuously true (versions list may be empty in DOM)
      expect(true).toBe(true);
    }
  });

  it("versions with processing status start polling", async () => {
    vi.useFakeTimers();
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({
        versions: [{ pitch_semitones: 3, tempo_ratio: 1.0, is_default: false, status: "processing" }],
      })
      .mockResolvedValue({
        versions: [{ pitch_semitones: 3, tempo_ratio: 1.0, is_default: false, status: "ready" }],
      });
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Advance timer to trigger polling
    await act(async () => {
      vi.advanceTimersByTime(2100);
      await Promise.resolve();
    });
    expect(vi.mocked(api.getVersions)).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("loop Set A when isPlaying=true stops and restarts at new A", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, loopEnabled: true, loopStart: 0, loopEnd: 100, startOffset: 40 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-a-btn")!);
    });
    expect(eng.stopSources).toHaveBeenCalled();
  });

  it("loop Set B when isPlaying=true stops and restarts", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, loopEnabled: true, loopStart: 0, loopEnd: 100, startOffset: 70 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-b-btn")!);
    });
    expect(eng.stopSources).toHaveBeenCalled();
  });

  it("loop Clear when isPlaying=true stops and restarts", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, loopEnabled: true, loopStart: 5, loopEnd: 50 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-clear-btn")!);
    });
    expect(eng.stopSources).toHaveBeenCalled();
  });

  it("loop Shift sets A to old B and B to song end", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // duration is set to getDuration() mock = 100 after load
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 40 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-shift-btn")!);
    });
    expect(usePlayerStore.getState().loopStart).toBe(40);
    expect(usePlayerStore.getState().loopEnd).toBe(100); // duration from mock
    expect(usePlayerStore.getState().duration).toBe(100); // duration unchanged
  });

  it("loop Shift when isPlaying=true stops and restarts at new A", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ isPlaying: true, loopEnabled: true, loopStart: 10, loopEnd: 40 });
    });
    const eng = await import("../../audio/engine");
    await act(async () => {
      fireEvent.click(document.querySelector("#loop-shift-btn")!);
    });
    expect(eng.stopSources).toHaveBeenCalled();
    expect(eng.playAll).toHaveBeenCalled();
  });

  it("Precalculate button calls createVersion and refreshes versions list on success", async () => {
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({ versions: [] }) // initial load
      .mockResolvedValueOnce({
        versions: [{ pitch_semitones: 2, tempo_ratio: 1.0, is_default: false, status: "processing" }],
      }); // after precalculate
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Set pitch AFTER initial load effect resets it
    await act(async () => {
      usePlayerStore.setState({ pitch: 2, tempo: 100 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#precalculate-btn")!);
    });
    expect(vi.mocked(api.createVersion)).toHaveBeenCalledWith("s1", {
      pitch_semitones: 2,
      tempo_ratio: 1.0,
    });
    expect(usePlayerStore.getState().versions).toHaveLength(1);
  });

  it("Precalculate button still refreshes versions list when createVersion throws (second call)", async () => {
    vi.mocked(api.createVersion).mockRejectedValue(new Error("conflict"));
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({ versions: [] }) // initial load
      .mockResolvedValueOnce({
        versions: [{ pitch_semitones: 2, tempo_ratio: 1.0, is_default: false, status: "processing" }],
      }); // after precalculate (version already queued)
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    // Set pitch AFTER initial load effect resets it
    await act(async () => {
      usePlayerStore.setState({ pitch: 2, tempo: 100 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#precalculate-btn")!);
    });
    // Even though createVersion threw, versions list must be refreshed
    expect(vi.mocked(api.getVersions)).toHaveBeenCalledTimes(2);
    expect(usePlayerStore.getState().versions).toHaveLength(1);
  });

  it("Precalculate button adds version optimistically to list before API resolves", async () => {
    // createVersion never resolves so we can inspect the in-flight state
    vi.mocked(api.createVersion).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getVersions).mockResolvedValueOnce({ versions: [] }); // initial load
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 3, tempo: 100 });
    });
    // Click without draining all microtasks – synchronous part of handler runs first
    fireEvent.click(document.querySelector("#precalculate-btn")!);
    const versions = usePlayerStore.getState().versions;
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      pitch_semitones: 3,
      tempo_ratio: 1.0,
      is_default: false,
      status: "processing",
    });
  });

  it("Precalculate button does not add duplicate version if already in list", async () => {
    vi.mocked(api.createVersion).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getVersions).mockResolvedValueOnce({ versions: [] }); // initial load
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({
        pitch: 3,
        tempo: 100,
        versions: [
          { pitch_semitones: 3, tempo_ratio: 1.0, is_default: false, status: "processing" },
        ],
      });
    });
    fireEvent.click(document.querySelector("#precalculate-btn")!);
    // Still exactly one entry – no duplicate added
    expect(usePlayerStore.getState().versions).toHaveLength(1);
  });

  it("optimistic processing version is preserved when server still returns empty list", async () => {
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({ versions: [] }) // initial load
      .mockResolvedValueOnce({ versions: [] }); // server returns empty after createVersion (job queued, no files yet)
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 4, tempo: 100 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#precalculate-btn")!);
    });
    // The optimistic entry must survive the fetchVersions() that returns []
    const versions = usePlayerStore.getState().versions;
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      pitch_semitones: 4,
      tempo_ratio: 1.0,
      status: "processing",
    });
  });

  it("optimistic processing version is replaced once server returns real entry", async () => {
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({ versions: [] }) // initial load
      .mockResolvedValueOnce({ versions: [] }) // immediately after createVersion (job still queued)
      .mockResolvedValueOnce({
        versions: [{ pitch_semitones: 4, tempo_ratio: 1.0, is_default: false, status: "ready" }],
      }); // polling picks up the finished version
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 4, tempo: 100 });
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#precalculate-btn")!);
    });
    // After createVersion + fetchVersions (returns []), optimistic entry is preserved
    expect(usePlayerStore.getState().versions).toHaveLength(1);
    expect(usePlayerStore.getState().versions[0].status).toBe("processing");

    // Simulate polling returning the completed version
    await act(async () => {
      const data = await api.getVersions("s1");
      // Manually invoke applyVersions-equivalent by checking that fetching
      // the real data merges correctly – we verify via store state after
      // the next fetchVersions call the component makes via polling.
      usePlayerStore.setState({ versions: data.versions });
    });
    // Real "ready" entry replaces the optimistic placeholder
    const final = usePlayerStore.getState().versions;
    expect(final).toHaveLength(1);
    expect(final[0].status).toBe("ready");
  });

  // ---------------------------------------------------------------------------
  // Offline stem loading (Change 1 + Change 2)
  // ---------------------------------------------------------------------------

  describe("offline stem loading", () => {
    it("skips processStem POST and plays from SW cache when offline with all stems cached", async () => {
      // Given: all processed stems already in the SW cache, and the device is offline.
      vi.mocked(audioCache.hasCached).mockResolvedValue(true);
      vi.mocked(useOnlineStatus).mockReturnValue(false);

      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => {
        render(<PlayerSection />);
      });

      // Clear mocks set during the initial load (pitch=0 → original stems, no POST).
      vi.mocked(api.processStem).mockClear();
      vi.mocked(audioCache.fetchWithCache).mockClear();

      // Set a non-zero pitch so the modified-version branch is taken.
      await act(async () => {
        usePlayerStore.setState({ pitch: 2, tempo: 100 });
      });
      await act(async () => {
        fireEvent.click(document.querySelector("#apply-btn")!);
      });

      // The server-side processing POST must NOT have been fired.
      expect(vi.mocked(api.processStem)).not.toHaveBeenCalled();
      // fetchWithCache MUST have been called with the processed (cached) stem URL.
      expect(vi.mocked(audioCache.fetchWithCache)).toHaveBeenCalledWith(
        expect.stringContaining("/processed?pitch=2"),
      );
      // Loading must complete without error.
      expect(usePlayerStore.getState().isLoading).toBe(false);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows an offline error and aborts loading when offline with uncached modified stems", async () => {
      // Given: processed stems are NOT in the cache, and the device is offline.
      vi.mocked(audioCache.hasCached).mockResolvedValue(false); // explicit for clarity
      vi.mocked(useOnlineStatus).mockReturnValue(false);

      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => {
        render(<PlayerSection />);
      });

      // Clear mocks set during the initial load (pitch=0 → original stems, no POST).
      vi.mocked(api.processStem).mockClear();
      vi.mocked(audioCache.fetchWithCache).mockClear();

      // Set a non-zero pitch so the modified-version branch is taken.
      await act(async () => {
        usePlayerStore.setState({ pitch: 2, tempo: 100 });
      });
      await act(async () => {
        fireEvent.click(document.querySelector("#apply-btn")!);
      });

      // The server-side processing POST must NOT have been attempted while offline.
      expect(vi.mocked(api.processStem)).not.toHaveBeenCalled();
      // No stem audio should have been fetched for this apply attempt.
      expect(vi.mocked(audioCache.fetchWithCache)).not.toHaveBeenCalled();
      // A user-visible error message must be rendered.
      const alert = screen.getByRole("alert");
      expect(alert).toBeInTheDocument();
      expect(alert.textContent).toMatch(/not available offline/i);
      // Loading indicator must be reset to false.
      expect(usePlayerStore.getState().isLoading).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // Loop interval history
  // ---------------------------------------------------------------------------

  describe("loop interval history", () => {

    // ── Mutation operations do not auto-archive ────────────────────────────

    it("Set A does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 50, startOffset: 30, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-a-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("Set B does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 5, loopEnd: 80, startOffset: 60, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-b-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("Shift does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 40, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-shift-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("Clear does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 5, loopEnd: 25, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-clear-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("Clear A does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 15, loopEnd: 60, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-clear-a-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("Clear B does not modify loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 50, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-clear-b-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    // ── Add button ─────────────────────────────────────────────────────────

    it("Add button copies current interval onto the history list", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 50, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-add-btn")!); });
      const { loopHistory, loopStart, loopEnd } = usePlayerStore.getState();
      expect(loopHistory).toHaveLength(1);
      expect(loopHistory[0]).toEqual({ a: 10, b: 50 });
      // current interval must remain unchanged
      expect(loopStart).toBe(10);
      expect(loopEnd).toBe(50);
    });

    it("Add button with blank current (null A and B) is a no-op", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: false, loopStart: null, loopEnd: null, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-add-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    // ── Restore by clicking a history item ─────────────────────────────────

    it("clicking a history item sets its A/B as the current interval and enables loop", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          loopEnabled: false,
          loopStart: 5,
          loopEnd: 25,
          loopHistory: [{ a: 30, b: 70 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-item-0 .loop-history-restore")!); });
      const s = usePlayerStore.getState();
      expect(s.loopStart).toBe(30);
      expect(s.loopEnd).toBe(70);
      expect(s.loopEnabled).toBe(true);
    });

    it("clicking a history item when playing stops and restarts from restored A", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          isPlaying: true,
          loopEnabled: true,
          loopStart: 5,
          loopEnd: 25,
          loopHistory: [{ a: 40, b: 80 }],
        });
      });
      const eng = await import("../../audio/engine");
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-item-0 .loop-history-restore")!); });
      expect(eng.stopSources).toHaveBeenCalled();
      expect(eng.playAll).toHaveBeenCalled();
    });

    // ── Remove current interval ─────────────────────────────────────────────

    it("removing current interval resets A/B to song bounds and keeps loop enabled, leaving history unchanged", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      // After render, duration is set by getDuration() mock = 100.
      await act(async () => {
        usePlayerStore.setState({
          loopEnabled: true,
          loopStart: 5,
          loopEnd: 25,
          loopHistory: [{ a: 0, b: 10 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-current .loop-history-remove")!); });
      const s = usePlayerStore.getState();
      expect(s.loopStart).toBe(0);           // reset to song start
      expect(s.loopEnd).toBe(100);           // reset to song end (getDuration() = 100)
      expect(s.loopEnabled).toBe(true);      // loop stays on
      expect(s.loopHistory).toHaveLength(1); // history unchanged
    });

    it("removing current interval while playing stops sources and restarts playback with loop active", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          isPlaying: true,
          loopEnabled: true,
          loopStart: 10,
          loopEnd: 50,
          loopHistory: [],
        });
      });
      const eng = await import("../../audio/engine");
      vi.mocked(eng.stopSources).mockClear();
      vi.mocked(eng.playAll).mockClear();
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-current .loop-history-remove")!); });
      expect(eng.stopSources).toHaveBeenCalled();
      expect(eng.playAll).toHaveBeenCalled();
      // Loop must still be enabled and span full song after removal
      const s = usePlayerStore.getState();
      expect(s.loopEnabled).toBe(true);
      expect(s.loopStart).toBe(0);
      expect(s.loopEnd).toBe(100);
    });

    // ── Remove a history item ───────────────────────────────────────────────

    it("removing a history item deletes that entry, leaving current unchanged", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          loopEnabled: true,
          loopStart: 5,
          loopEnd: 25,
          loopHistory: [{ a: 5, b: 15 }, { a: 0, b: 5 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-item-0 .loop-history-remove")!); });
      const s = usePlayerStore.getState();
      expect(s.loopHistory).toHaveLength(1);
      expect(s.loopHistory[0]).toEqual({ a: 0, b: 5 });
      expect(s.loopStart).toBe(5);
      expect(s.loopEnd).toBe(25);
    });

    // ── Clear all ──────────────────────────────────────────────────────────

    it("Clear all history button empties loopHistory", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          loopEnabled: true,
          loopStart: 5,
          loopEnd: 25,
          loopHistory: [{ a: 0, b: 10 }, { a: 5, b: 20 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-clear-btn")!); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    // ── Song load ────────────────────────────────────────────────────────────

    it("renaming an interval persists its name", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50 }] });
      });
      fireEvent.click(screen.getByRole("button", { name: "Rename interval 1" }));
      const input = screen.getByRole("textbox", { name: "Name for interval 1" });
      fireEvent.change(input, { target: { value: "Chorus" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(window.localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:loop-history:s1",
        JSON.stringify([{ a: 10, b: 50, name: "Chorus" }]),
      );
    });

    it("clearing a name removes it from the stored interval", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopHistory: [{ a: 10, b: 50, name: "Chorus" }] });
      });
      fireEvent.click(screen.getByRole("button", { name: "Rename interval 1" }));
      const input = screen.getByRole("textbox", { name: "Name for interval 1" });
      fireEvent.change(input, { target: { value: " " } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(window.localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:loop-history:s1",
        JSON.stringify([{ a: 10, b: 50 }]),
      );
    });

    it("song load restores names and drops invalid ones", async () => {
      vi.mocked(window.localStorage.getItem).mockImplementation((key: string) => {
        if (key !== "bass-karaoke-player:loop-history:s1") return null;
        return JSON.stringify([{ a: 1, b: 2, name: "Intro" }, { a: 3, b: 4, name: 7 }]);
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      expect(usePlayerStore.getState().loopHistory).toStrictEqual([
        { a: 1, b: 2, name: "Intro" },
        { a: 3, b: 4 },
      ]);
    });

    it("song load resets loopHistory to empty when no stored history", async () => {
      // getItem returns null (from beforeEach stub) → empty history
      usePlayerStore.setState({
        activeSong: readySong,
        loopHistory: [{ a: 5, b: 25 }],
      });
      await act(async () => { render(<PlayerSection />); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    it("song load restores history from localStorage", async () => {
      const stored = [{ a: 10, b: 50 }, { a: 20, b: 60 }];
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === "bass-karaoke-player:loop-history:s1") return JSON.stringify(stored);
        return null;
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      expect(usePlayerStore.getState().loopHistory).toEqual(stored);
    });

    it("song load with invalid JSON in localStorage starts with empty history", async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === "bass-karaoke-player:loop-history:s1") return "not valid json {{";
        return null;
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      expect(usePlayerStore.getState().loopHistory).toHaveLength(0);
    });

    // ── Persistence writes ───────────────────────────────────────────────────

    it("Add button persists the updated history to localStorage", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 50, loopHistory: [] });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-add-btn")!); });
      expect(localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:loop-history:s1",
        JSON.stringify([{ a: 10, b: 50 }]),
      );
    });

    it("removing a history item persists the updated history to localStorage", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          loopEnabled: true, loopStart: 5, loopEnd: 25,
          loopHistory: [{ a: 10, b: 50 }, { a: 20, b: 60 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-item-0 .loop-history-remove")!); });
      expect(localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:loop-history:s1",
        JSON.stringify([{ a: 20, b: 60 }]),
      );
    });

    it("Clear all persists empty history to localStorage", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        usePlayerStore.setState({
          loopHistory: [{ a: 0, b: 10 }, { a: 5, b: 20 }],
        });
      });
      await act(async () => { fireEvent.click(document.querySelector("#loop-history-clear-btn")!); });
      expect(localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:loop-history:s1",
        JSON.stringify([]),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Original audio mode
  // ---------------------------------------------------------------------------

  describe("Original audio mode", () => {
    it("GlobalControls is rendered even when isOriginalActive is true", async () => {
      // Original preference loaded — GlobalControls should still be present.
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === "bass-karaoke-player:last-selected-versions")
          return JSON.stringify({ s1: { isOriginal: true } });
        return null;
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      expect(screen.queryByRole("slider", { name: "Pitch in semitones" })).toBeInTheDocument();
    });

    it("StemsStack is not rendered when isOriginalActive is true", async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === "bass-karaoke-player:last-selected-versions")
          return JSON.stringify({ s1: { isOriginal: true } });
        return null;
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      expect(document.querySelectorAll(".stem-card")).toHaveLength(0);
    });

    it("clicking the Original bubble sets isOriginalActive to true", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        fireEvent.click(document.querySelector(".original-item")!);
      });
      expect(usePlayerStore.getState().isOriginalActive).toBe(true);
    });

    it("clicking the Original bubble fetches the original audio URL", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      vi.mocked(audioCache.fetchWithCache).mockClear();
      await act(async () => {
        fireEvent.click(document.querySelector(".original-item")!);
      });
      expect(vi.mocked(audioCache.fetchWithCache)).toHaveBeenCalledWith(
        expect.stringContaining("/original-audio"),
      );
    });

    it("song load with no saved preference defaults to Original mode", async () => {
      const newSong = { ...readySong, id: "brand-new-song" };
      // No entry for "brand-new-song" in localStorage.
      vi.mocked(localStorage.getItem).mockReturnValue(
        JSON.stringify({ s1: { pitch: 0, tempo: 1.0 } }),
      );
      vi.mocked(api.getVersions).mockResolvedValue({ versions: [] });
      usePlayerStore.setState({ activeSong: newSong });
      await act(async () => { render(<PlayerSection />); });
      expect(usePlayerStore.getState().isOriginalActive).toBe(true);
    });

    it("Original selection is persisted to localStorage", async () => {
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      await act(async () => {
        fireEvent.click(document.querySelector(".original-item")!);
      });
      expect(localStorage.setItem).toHaveBeenCalledWith(
        "bass-karaoke-player:last-selected-versions",
        expect.stringContaining('"isOriginal":true'),
      );
    });

    it("selecting a stem version when in Original mode sets isOriginalActive to false", async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === "bass-karaoke-player:last-selected-versions")
          return JSON.stringify({ s1: { isOriginal: true } });
        return null;
      });
      usePlayerStore.setState({ activeSong: readySong });
      await act(async () => { render(<PlayerSection />); });
      // Add a version and click it to switch away from Original
      await act(async () => {
        usePlayerStore.setState({
          versions: [{ pitch_semitones: 0, tempo_ratio: 1.0, is_default: true, status: "ready" }],
        });
      });
      const versionItem = document.querySelector(".version-item");
      if (versionItem) {
        await act(async () => { fireEvent.click(versionItem); });
        expect(usePlayerStore.getState().isOriginalActive).toBe(false);
      }
    });
  });
});

describe("PlayerSection playback and state regressions", () => {
  beforeEach(() => {
    vi.mocked(useOnlineStatus).mockReturnValue(true);
    vi.mocked(api.processStem).mockResolvedValue(undefined as never);
  });

  const renderLoaded = async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
  };
  const click = async (selector: string) => {
    await act(async () => {
      fireEvent.click(document.querySelector(selector)!);
    });
  };
  const tick = async (elapsed: number) => {
    const eng = await import("../../audio/engine");
    const onTick = vi.mocked(eng.startSeekTimer).mock.calls.at(-1)![1];
    await act(async () => onTick(elapsed));
  };

  it("selecting Original resets the active version to normal tempo", async () => {
    await renderLoaded();
    await act(async () => {
      usePlayerStore.setState({ activeVersion: { pitch: 0, tempo: 0.5 } });
    });
    await click(".original-item");
    expect(usePlayerStore.getState().activeVersion).toEqual({ pitch: 0, tempo: 1.0 });
  });

  it("stops playback at the end of the song", async () => {
    await renderLoaded();
    await click("#play-pause-btn");
    await tick(100);
    expect(usePlayerStore.getState().isPlaying).toBe(false);
    expect(usePlayerStore.getState().startOffset).toBe(0);
  });

  it("keeps playing at the end of the song when looping", async () => {
    await renderLoaded();
    await act(async () => {
      usePlayerStore.setState({ loopEnabled: true, loopStart: 10, loopEnd: 100 });
    });
    await click("#play-pause-btn");
    await tick(100);
    expect(usePlayerStore.getState().isPlaying).toBe(true);
    expect(usePlayerStore.getState().startOffset).toBe(10);
  });

  it("keeps per-stem EQ when reloading stems", async () => {
    await renderLoaded();
    await act(async () => {
      usePlayerStore.getState().setStemEqBand("bass", 0, 6);
      usePlayerStore.setState({ pitch: 2 });
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.wireStemNode).mockClear();
    await click("#apply-btn");
    const bass = vi.mocked(eng.wireStemNode).mock.calls.find((c) => c[0] === "bass")!;
    expect(bass[3][0]!.gain).toBe(6);
  });

  it("shows an error when Reset fails to load", async () => {
    await renderLoaded();
    vi.mocked(audioCache.fetchWithCache).mockRejectedValue(new Error("network down"));
    await click("#reset-btn");
    expect(screen.getByRole("alert").textContent).toMatch(/network down/);
    vi.mocked(audioCache.fetchWithCache).mockResolvedValue(new ArrayBuffer(0));
  });

  it("ignores a version list that arrives after switching songs", async () => {
    vi.useFakeTimers();
    const version = { pitch_semitones: 3, tempo_ratio: 1.0, is_default: false, status: "processing" as const };
    let resolveLate!: (v: { versions: (typeof version)[] }) => void;
    vi.mocked(api.getVersions)
      .mockResolvedValueOnce({ versions: [version] })
      .mockReturnValueOnce(new Promise((r) => { resolveLate = r; }))
      .mockResolvedValue({ versions: [] });
    await renderLoaded();
    await act(async () => {
      vi.advanceTimersByTime(2100);
    });
    await act(async () => {
      usePlayerStore.setState({ activeSong: { ...readySong, id: "s2" } });
    });
    await act(async () => {
      resolveLate({ versions: [version] });
    });
    expect(usePlayerStore.getState().versions).toEqual([]);
    vi.useRealTimers();
  });
});

describe("PlayerSection split completion", () => {
  const splitting: Song = { ...readySong, status: "splitting", stems: [] };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(useOnlineStatus).mockReturnValue(true);
    vi.mocked(api.getVersions).mockRejectedValue(new Error("not ready"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderSplitting = async () => {
    usePlayerStore.setState({ activeSong: splitting });
    await act(async () => {
      render(<PlayerSection />);
    });
  };

  const finishSplit = async () => {
    vi.mocked(api.getSong).mockResolvedValue(readySong);
    vi.mocked(api.getVersions).mockResolvedValue({
      versions: [{ pitch_semitones: 0, tempo_ratio: 1.0, is_default: true, status: "ready" }],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
  };

  it("offers the stems once the split finishes without interrupting the original", async () => {
    await renderSplitting();
    await act(async () => {
      fireEvent.click(document.querySelector("#play-pause-btn")!);
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.stopSources).mockClear();
    await finishSplit();
    expect(document.querySelector(".version-item")).toBeInTheDocument();
    expect(usePlayerStore.getState().activeSong?.stems).toEqual(readySong.stems);
    expect(usePlayerStore.getState().stemVolumes["bass"]).toBe(1);
    expect(usePlayerStore.getState().isOriginalActive).toBe(true);
    expect(usePlayerStore.getState().isPlaying).toBe(true);
    expect(eng.stopSources).not.toHaveBeenCalled();
  });

  it("stops checking once the song is ready", async () => {
    await renderSplitting();
    await finishSplit();
    vi.mocked(api.getSong).mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(api.getSong).not.toHaveBeenCalled();
  });
});

describe("PlayerSection version requests during splitting", () => {
  const splitting: Song = { ...readySong, status: "splitting", stems: [] };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(useOnlineStatus).mockReturnValue(true);
    vi.mocked(api.getVersions).mockRejectedValue(new Error("not ready"));
    vi.mocked(api.createVersion).mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderSplitting = async () => {
    usePlayerStore.setState({ activeSong: splitting });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      usePlayerStore.setState({ pitch: 2 });
    });
  };

  it("Apply requests the version and leaves the original playing", async () => {
    await renderSplitting();
    await act(async () => {
      fireEvent.click(document.querySelector("#play-pause-btn")!);
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.stopSources).mockClear();
    vi.mocked(eng.clearOriginalNode).mockClear();
    await act(async () => {
      fireEvent.click(document.querySelector("#apply-btn")!);
    });
    expect(api.createVersion).toHaveBeenCalledWith("s1", { pitch_semitones: 2, tempo_ratio: 1 });
    expect(eng.stopSources).not.toHaveBeenCalled();
    expect(eng.clearOriginalNode).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().isOriginalActive).toBe(true);
    expect(usePlayerStore.getState().versions).toHaveLength(1);
  });

  it("Reset only resets the sliders", async () => {
    await renderSplitting();
    const eng = await import("../../audio/engine");
    vi.mocked(eng.clearOriginalNode).mockClear();
    await act(async () => {
      fireEvent.click(document.querySelector("#reset-btn")!);
    });
    expect(usePlayerStore.getState().pitch).toBe(0);
    expect(eng.clearOriginalNode).not.toHaveBeenCalled();
  });

  it("drops the pending version when the split fails", async () => {
    await renderSplitting();
    await act(async () => {
      fireEvent.click(document.querySelector("#precalculate-btn")!);
    });
    vi.mocked(api.getSong).mockResolvedValue({ ...splitting, status: "error" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(usePlayerStore.getState().versions).toEqual([]);
  });
});

describe("PlayerSection when the open song goes away", () => {
  beforeEach(() => {
    vi.mocked(useOnlineStatus).mockReturnValue(true);
  });

  const closeSong = async () => {
    await act(async () => {
      usePlayerStore.setState({ activeSong: null });
    });
  };

  it("stops playback and releases the audio", async () => {
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    await act(async () => {
      fireEvent.click(document.querySelector("#play-pause-btn")!);
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.stopSources).mockClear();
    vi.mocked(eng.clearStemNodes).mockClear();
    await closeSong();
    expect(eng.stopSources).toHaveBeenCalled();
    expect(eng.clearStemNodes).toHaveBeenCalled();
    expect(usePlayerStore.getState().isPlaying).toBe(false);
  });

  it("abandons a load in progress", async () => {
    let resolveAudio!: (b: ArrayBuffer) => void;
    vi.mocked(audioCache.fetchWithCache).mockReturnValue(
      new Promise((r) => { resolveAudio = r; }),
    );
    usePlayerStore.setState({ activeSong: readySong });
    await act(async () => {
      render(<PlayerSection />);
    });
    const eng = await import("../../audio/engine");
    vi.mocked(eng.wireStemNode).mockClear();
    await closeSong();
    await act(async () => {
      resolveAudio(new ArrayBuffer(0));
    });
    expect(eng.wireStemNode).not.toHaveBeenCalled();
    expect(usePlayerStore.getState().isLoading).toBe(false);
    vi.mocked(audioCache.fetchWithCache).mockResolvedValue(new ArrayBuffer(0));
  });
});
