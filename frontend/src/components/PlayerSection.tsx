import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePlayerStore } from "../store/playerStore";
import { api } from "../api/client";
import * as eng from "../audio/engine";
import * as audioCache from "../audio/audioCache";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { GlobalControls } from "./GlobalControls";
import { StemsStack } from "./StemsStack";
import { PlaybackBar } from "./PlaybackBar";
import { LoopSection } from "./LoopSection";
import { VersionsPicker } from "./VersionsPicker";
import type { LoopHistoryItem, StemName, Version } from "../types";
import { getSongArtist, getSongTitle } from "../utils/songDisplay";

const POLL_MS = 2000;
const LAST_SELECTED_VERSIONS_KEY = "bass-karaoke-player:last-selected-versions";
const LOOP_HISTORY_KEY_PREFIX = "bass-karaoke-player:loop-history";

type LastSelectedVersion = { pitch: number; tempo: number; isOriginal?: boolean };
type LastSelectedVersionsBySong = Record<string, LastSelectedVersion>;

const readLastSelectedVersions = (): LastSelectedVersionsBySong => {
  try {
    const raw = window.localStorage.getItem(LAST_SELECTED_VERSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};

    const result: LastSelectedVersionsBySong = {};
    for (const [songId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const v = value as Record<string, unknown>;
      if (v.isOriginal === true) {
        result[songId] = { pitch: 0, tempo: 1.0, isOriginal: true };
      } else {
        const pitch = v.pitch;
        const tempo = v.tempo;
        if (typeof pitch === "number" && typeof tempo === "number") {
          result[songId] = { pitch, tempo };
        }
      }
    }
    return result;
  } catch {
    return {};
  }
};

const readLoopHistory = (songId: string): LoopHistoryItem[] => {
  try {
    const raw = window.localStorage.getItem(`${LOOP_HISTORY_KEY_PREFIX}:${songId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is LoopHistoryItem =>
          item !== null &&
          typeof item === "object" &&
          (item.a === null || typeof item.a === "number") &&
          (item.b === null || typeof item.b === "number"),
      )
      .map(({ a, b, name }) => ({ a, b, ...(typeof name === "string" && name && { name }) }));
  } catch {
    return [];
  }
};

const persistLoopHistory = (songId: string, items: LoopHistoryItem[]): void => {
  try {
    window.localStorage.setItem(
      `${LOOP_HISTORY_KEY_PREFIX}:${songId}`,
      JSON.stringify(items),
    );
  } catch {
    // ignore
  }
};

export function PlayerSection() {
  const activeSong = usePlayerStore((s) => s.activeSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);
  const setIsLoading = usePlayerStore((s) => s.setIsLoading);
  const setDuration = usePlayerStore((s) => s.setDuration);
  const setStartOffset = usePlayerStore((s) => s.setStartOffset);
  const setStartTime = usePlayerStore((s) => s.setStartTime);
  const setVersions = usePlayerStore((s) => s.setVersions);
  const setPitch = usePlayerStore((s) => s.setPitch);
  const setTempo = usePlayerStore((s) => s.setTempo);
  const setActiveVersion = usePlayerStore((s) => s.setActiveVersion);
  const initStemControls = usePlayerStore((s) => s.initStemControls);
  const setActiveSong = usePlayerStore((s) => s.setActiveSong);
  const updateSong = usePlayerStore((s) => s.updateSong);
  const globalEq = usePlayerStore((s) => s.globalEq);
  const isLoading = usePlayerStore((s) => s.isLoading);

  const pitch = usePlayerStore((s) => s.pitch);
  const tempo = usePlayerStore((s) => s.tempo);
  const startOffset = usePlayerStore((s) => s.startOffset);
  const duration = usePlayerStore((s) => s.duration);
  const loopEnabled = usePlayerStore((s) => s.loopEnabled);
  const loopStart = usePlayerStore((s) => s.loopStart);
  const loopEnd = usePlayerStore((s) => s.loopEnd);
  const setLoopEnabled = usePlayerStore((s) => s.setLoopEnabled);
  const setLoopStart = usePlayerStore((s) => s.setLoopStart);
  const setLoopEnd = usePlayerStore((s) => s.setLoopEnd);
  const pushLoopHistoryItem = usePlayerStore((s) => s.pushLoopHistoryItem);
  const removeLoopHistoryItem = usePlayerStore((s) => s.removeLoopHistoryItem);
  const renameLoopHistoryItem = usePlayerStore((s) => s.renameLoopHistoryItem);
  const clearLoopHistory = usePlayerStore((s) => s.clearLoopHistory);
  const setLoopHistory = usePlayerStore((s) => s.setLoopHistory);
  const activeVersion = usePlayerStore((s) => s.activeVersion);
  const isOriginalActive = usePlayerStore((s) => s.isOriginalActive);
  const setIsOriginalActive = usePlayerStore((s) => s.setIsOriginalActive);
  const [stemsCollapsed, setStemsCollapsed] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [isPrecalculating, setIsPrecalculating] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const isOnline = useOnlineStatus();

  // A song can be loaded before it is split, to play the original meanwhile.
  const splitPending =
    activeSong?.status === "queued" || activeSong?.status === "splitting";

  const versionPollRef = useRef<number | null>(null);
  const loadRequestRef = useRef(0);
  const lastSelectedVersionsRef = useRef<LastSelectedVersionsBySong>(
    readLastSelectedVersions(),
  );
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  const persistLastSelectedVersion = (
    songId: string,
    pitchSemitones: number,
    tempoRatio: number,
    isOriginal?: boolean,
  ) => {
    const entry: LastSelectedVersion = isOriginal
      ? { pitch: 0, tempo: 1.0, isOriginal: true }
      : { pitch: pitchSemitones, tempo: tempoRatio };
    lastSelectedVersionsRef.current = {
      ...lastSelectedVersionsRef.current,
      [songId]: entry,
    };
    try {
      window.localStorage.setItem(
        LAST_SELECTED_VERSIONS_KEY,
        JSON.stringify(lastSelectedVersionsRef.current),
      );
    } catch {
      // ignore
    }
  };

  const applyVersions = (versions: Version[]) => {
    // The server now returns status "processing" for versions currently being
    // processed (via _in_progress in main.py), so polling restarts naturally
    // on song reload even after navigating away and back.
    //
    // The optimistic "processing" entries injected by handlePrecalculate are
    // preserved here for the brief window before the first poll confirms the
    // server-side state.  Once the server returns an entry for the same
    // (pitch, tempo) pair the optimistic placeholder is naturally replaced.
    const existing = usePlayerStore.getState().versions;
    const optimisticOnly = existing.filter(
      (ev) =>
        ev.status === "processing" &&
        !versions.some(
          (sv) =>
            sv.pitch_semitones === ev.pitch_semitones &&
            sv.tempo_ratio === ev.tempo_ratio,
        ),
    );
    const merged = [...versions, ...optimisticOnly];
    setVersions(merged);
    const hasProcessing = merged.some(
      (v) => v.status === "processing" || v.status === "partial",
    );
    if (hasProcessing) startVersionPolling();
    else stopVersionPolling();
  };

  const resolvePreferredVersion = (
    songId: string,
    versions: Version[],
  ): LastSelectedVersion => {
    const saved = lastSelectedVersionsRef.current[songId];
    if (!saved) return { pitch: 0, tempo: 1.0, isOriginal: true };
    if (saved.isOriginal) return { pitch: 0, tempo: 1.0, isOriginal: true };

    const matched = versions.find(
      (v) =>
        v.pitch_semitones === saved.pitch &&
        v.tempo_ratio === saved.tempo &&
        v.status !== "processing",
    );
    if (!matched) return { pitch: 0, tempo: 1.0 };
    return { pitch: matched.pitch_semitones, tempo: matched.tempo_ratio };
  };

  const beginLoadRequest = () => {
    loadRequestRef.current += 1;
    return loadRequestRef.current;
  };

  // -----------------------------------------------------------------------
  // Stem loading
  // -----------------------------------------------------------------------
  const fetchAndDecodeStems = async (
    pitchSemitones: number,
    tempoRatio: number,
  ) => {
    if (!activeSong) return;
    const requestId = loadRequestRef.current;
    const ctx = eng.getOrCreateCtx();
    eng.clearStemNodes();
    eng.clearOriginalNode();
    setIsOriginalActive(false);

    const useProcessed = pitchSemitones !== 0 || tempoRatio !== 1;

    // For modified versions decide the loading strategy upfront, before
    // spawning per-stem fetches.
    //
    // • If all stems are already in the SW cache: skip the server-side
    //   rubberband POST entirely and go straight to the cached GETs.
    //   This makes previously-loaded modified versions available offline.
    //
    // • If stems are NOT cached and the device is offline: fail fast with
    //   a user-friendly error instead of silently falling back to the
    //   unmodified stem audio.
    let skipProcessPost = false;
    if (useProcessed) {
      const processedUrls = activeSong.stems.map((stem) =>
        api.processedStemUrl(activeSong.id, stem, pitchSemitones, tempoRatio),
      );
      const allCached = await audioCache.hasCached(processedUrls);

      if (!allCached && !isOnline) {
        throw new Error(
          "This version is not available offline. Load it while connected to the internet first.",
        );
      }

      skipProcessPost = allCached;
    }

    const results = await Promise.all(
      activeSong.stems.map(async (stem) => {
        let url: string;
        if (useProcessed) {
          if (skipProcessPost) {
            // All stems confirmed cached — skip the POST trigger entirely.
            url = api.processedStemUrl(activeSong.id, stem, pitchSemitones, tempoRatio);
          } else {
            await api.processStem(activeSong.id, stem, {
              pitch_semitones: pitchSemitones,
              tempo_ratio: tempoRatio,
            });
            url = api.processedStemUrl(activeSong.id, stem, pitchSemitones, tempoRatio);
          }
        } else {
          url = api.stemUrl(activeSong.id, stem);
        }
        const encoded = await audioCache.fetchWithCache(url);
        // decodeAudioData may consume/mutate input buffers in some engines;
        // fetchWithCache always returns a fresh buffer not held by any cache layer.
        const audio = await ctx.decodeAudioData(encoded);
        return { stem, audio };
      }),
    );

    if (requestId !== loadRequestRef.current) return;

    const stemVolumes = usePlayerStore.getState().stemVolumes;
    const stemMuted = usePlayerStore.getState().stemMuted;
    const stemEq = usePlayerStore.getState().stemEq;

    for (const { stem, audio } of results) {
      const vol = stemMuted[stem] ? 0 : (stemVolumes[stem] ?? 1);
      eng.wireStemNode(stem as StemName, audio, vol, stemEq[stem] ?? globalEq);
    }

    const dur = eng.getDuration() * tempoRatio;
    setDuration(dur);
  };

  // -----------------------------------------------------------------------
  // Original audio loading
  // -----------------------------------------------------------------------
  const fetchAndDecodeOriginal = async () => {
    if (!activeSong) return;
    const requestId = loadRequestRef.current;
    const ctx = eng.getOrCreateCtx();
    const url = api.originalAudioUrl(activeSong.id);
    const encoded = await audioCache.fetchWithCache(url);
    if (requestId !== loadRequestRef.current) return;
    const audioBuffer = await ctx.decodeAudioData(encoded);
    if (requestId !== loadRequestRef.current) return;
    eng.clearOriginalNode();
    eng.wireOriginalNode(audioBuffer);
    const dur = eng.getDuration();
    setDuration(dur);
  };

  const handleSelectOriginal = async () => {
    if (!activeSong) return;
    const wasPlaying = isPlayingRef.current;
    const savedOffset = getCurrentPos();
    const requestId = beginLoadRequest();
    stopAll();
    eng.clearStemNodes();
    setIsOriginalActive(true);
    setActiveVersion(0, 1.0);
    persistLastSelectedVersion(activeSong.id, 0, 1.0, true);
    setIsLoading(true);
    setLoadError(null);
    try {
      await fetchAndDecodeOriginal();
      if (requestId === loadRequestRef.current && wasPlaying) playAll(savedOffset);
    } catch (e) {
      console.error("Load original failed:", e);
      if (requestId === loadRequestRef.current) {
        setLoadError((e as Error).message ?? "Failed to load original audio.");
      }
    } finally {
      if (requestId === loadRequestRef.current) setIsLoading(false);
    }
  };


  const isStillActive = (songId: string) =>
    usePlayerStore.getState().activeSong?.id === songId;

  const fetchVersions = async () => {
    if (!activeSong) return;
    try {
      const data = await api.getVersions(activeSong.id);
      if (!isStillActive(activeSong.id)) return;
      applyVersions(data.versions);
    } catch {
      // ignore
    }
  };

  const startVersionPolling = () => {
    if (versionPollRef.current) return;
    versionPollRef.current = window.setInterval(async () => {
      if (!activeSong) return;
      try {
        const data = await api.getVersions(activeSong.id);
        if (!isStillActive(activeSong.id)) return;
        applyVersions(data.versions);
      } catch {
        // ignore
      }
    }, POLL_MS);
  };

  const stopVersionPolling = () => {
    if (versionPollRef.current) {
      clearInterval(versionPollRef.current);
      versionPollRef.current = null;
    }
  };

  // Clean up polling on unmount
  useEffect(() => {
    return () => stopVersionPolling();
  }, []);

  // -----------------------------------------------------------------------
  // Playback controls
  // -----------------------------------------------------------------------
  const getCurrentPos = () => {
    const s = usePlayerStore.getState();
    const tempoRatio = s.activeVersion.tempo;
    return s.isPlaying
      ? s.startOffset + (eng.currentTime() - s.startTime) * tempoRatio
      : s.startOffset;
  };

  const startSeekTimer = () => {
    eng.startSeekTimer(getCurrentPos, (elapsed) => {
      const s = usePlayerStore.getState();
      if (!s.isPlaying) return;
      if (s.loopEnabled && s.loopEnd !== null && elapsed >= s.loopEnd) {
        setStartOffset(s.loopStart ?? 0);
        setStartTime(eng.currentTime());
        return;
      }
      const looping = s.loopEnabled && s.loopStart !== null && s.loopEnd !== null;
      if (!looping && s.duration > 0 && elapsed >= s.duration) {
        stopAll();
        return;
      }
      const clamped = Math.min(elapsed, s.duration);
      setStartOffset(clamped);
      setStartTime(eng.currentTime());
    });
  };

  const playAll = (offset: number) => {
    const s = usePlayerStore.getState();
    const tempoRatio = s.activeVersion.tempo;
    const engineOffset = offset / tempoRatio;
    const engineLoopStart = s.loopStart !== null ? s.loopStart / tempoRatio : null;
    const engineLoopEnd = s.loopEnd !== null ? s.loopEnd / tempoRatio : null;
    eng.playAll(engineOffset, s.loopEnabled, engineLoopStart, engineLoopEnd);

    const effectiveOffset =
      s.loopEnabled && s.loopStart !== null
        ? Math.max(s.loopStart, Math.min(offset, s.loopEnd ?? s.duration))
        : offset;

    setStartOffset(effectiveOffset);
    setStartTime(eng.currentTime());
    setIsPlaying(true);
    startSeekTimer();
  };

  const pauseAll = () => {
    const s = usePlayerStore.getState();
    const tempoRatio = s.activeVersion.tempo;
    const newOffset = s.startOffset + (eng.currentTime() - s.startTime) * tempoRatio;
    setStartOffset(newOffset);
    eng.stopSources();
    eng.stopSeekTimer();
    setIsPlaying(false);
  };

  const stopAll = () => {
    eng.stopSources();
    eng.stopSeekTimer();
    setIsPlaying(false);
    setStartOffset(0);
  };

  const handlePlayPause = () => {
    if (isPlaying) pauseAll();
    else playAll(startOffset);
  };

  const handleStop = () => stopAll();

  const handleSeek = (val: number) => {
    setStartOffset(val);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(val);
    }
  };

  const handleSeekRelative = (delta: number) => {
    const s = usePlayerStore.getState();
    const current = getCurrentPos();
    const newPos = Math.max(0, Math.min(current + delta, s.duration));
    handleSeek(newPos);
  };

  // -----------------------------------------------------------------------
  // Loop controls
  // -----------------------------------------------------------------------

  const handleBack = () => {
    const target = loopEnabled ? (loopStart ?? 0) : 0;
    handleSeek(target);
  };

  const handleLoopToggle = () => {
    const newEnabled = !loopEnabled;
    if (newEnabled && loopStart === null) {
      setLoopStart(0);
      setLoopEnd(duration);
    }
    setLoopEnabled(newEnabled);
    if (isPlaying) {
      const offset = getCurrentPos();
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(offset);
    }
  };

  const handleLoopSetA = () => {
    const pos = getCurrentPos();
    const newStart = Math.min(pos, loopEnd ?? duration);
    setLoopStart(newStart);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(newStart);
    }
  };

  const handleLoopSetB = () => {
    const pos = getCurrentPos();
    const newEnd = Math.max(pos, loopStart ?? 0);
    setLoopEnd(newEnd);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      const offset = Math.min(startOffset, newEnd);
      playAll(offset);
    }
  };

  const handleLoopClear = () => {
    setLoopEnabled(false);
    setLoopStart(null);
    setLoopEnd(null);
    if (isPlaying) {
      const offset = getCurrentPos();
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(offset);
    }
  };

  const handleLoopClearA = () => {
    setLoopStart(0);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(0);
    }
  };

  const handleLoopClearB = () => {
    setLoopEnd(duration);
    if (isPlaying) {
      const offset = Math.min(startOffset, duration);
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(offset);
    }
  };

  const handleLoopShift = () => {
    // Shift loop window forward: new A = old B, new B = song end.
    // This starts a new loop section that begins where the old one ended.
    const s = usePlayerStore.getState();
    const newA = s.loopEnd ?? s.duration;
    const newB = s.duration;
    setLoopStart(newA);
    setLoopEnd(newB);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(newA);
    }
  };

  const handleLoopSetAValue = (val: number) => {
    const s = usePlayerStore.getState();
    const newStart = Math.max(0, Math.min(val, s.loopEnd ?? s.duration));
    setLoopStart(newStart);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(newStart);
    }
  };

  const handleLoopSetBValue = (val: number) => {
    const s = usePlayerStore.getState();
    const newEnd = Math.max(s.loopStart ?? 0, Math.min(val, s.duration));
    setLoopEnd(newEnd);
    if (isPlaying) {
      eng.stopSources();
      eng.stopSeekTimer();
      const offset = Math.min(startOffset, newEnd);
      playAll(offset);
    }
  };

  const handleLoopAdjustA = (delta: number) => {
    const s = usePlayerStore.getState();
    const current = s.loopStart ?? 0;
    handleLoopSetAValue(current + delta);
  };

  const handleLoopAdjustB = (delta: number) => {
    const s = usePlayerStore.getState();
    const current = s.loopEnd ?? s.duration;
    handleLoopSetBValue(current + delta);
  };

  const handleAddCurrentToHistory = () => {
    const s = usePlayerStore.getState();
    if (s.loopStart === null && s.loopEnd === null) return;
    pushLoopHistoryItem({ a: s.loopStart, b: s.loopEnd });
    if (activeSong) persistLoopHistory(activeSong.id, usePlayerStore.getState().loopHistory);
  };

  const handleRestoreHistoryItem = (index: number) => {
    const s = usePlayerStore.getState();
    const item = s.loopHistory[index];
    if (!item) return;
    setLoopStart(item.a);
    setLoopEnd(item.b);
    if (item.a !== null && item.b !== null) {
      setLoopEnabled(true);
    }
    if (isPlaying) {
      const newStart = item.a ?? 0;
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(newStart);
    }
  };

  const handleRemoveCurrentInterval = () => {
    // Reset interval to full song span but keep looping enabled.
    setLoopStart(0);
    setLoopEnd(duration);
    setLoopEnabled(true);
    if (isPlaying) {
      const offset = getCurrentPos();
      eng.stopSources();
      eng.stopSeekTimer();
      playAll(offset);
    }
  };

  const handleRemoveHistoryItem = (index: number) => {
    removeLoopHistoryItem(index);
    if (activeSong) persistLoopHistory(activeSong.id, usePlayerStore.getState().loopHistory);
  };

  const handleRenameHistoryItem = (index: number, name: string) => {
    renameLoopHistoryItem(index, name);
    if (activeSong) persistLoopHistory(activeSong.id, usePlayerStore.getState().loopHistory);
  };

  const handleClearLoopHistory = () => {
    clearLoopHistory();
    if (activeSong) persistLoopHistory(activeSong.id, []);
  };

  // -----------------------------------------------------------------------
  // Global controls (pitch/tempo)
  // -----------------------------------------------------------------------
  const handleApply = async () => {
    if (!activeSong) return;
    // No stems to load yet: only request the version and keep the original.
    if (splitPending) return handlePrecalculate();
    const pitchSemitones = pitch;
    const tempoRatio = tempo / 100;
    const wasPlaying = isPlaying;
    const savedOffset = getCurrentPos();
    const requestId = beginLoadRequest();
    stopAll();
    setIsLoading(true);
    setLoadError(null);

    // Optimistically add a "processing" bubble so the version is visible in the
    // UI immediately, matching the behaviour of the Precalculate button.
    const currentVersions = usePlayerStore.getState().versions;
    if (
      !currentVersions.some(
        (v) => v.pitch_semitones === pitchSemitones && v.tempo_ratio === tempoRatio,
      )
    ) {
      setVersions([
        ...currentVersions,
        {
          pitch_semitones: pitchSemitones,
          tempo_ratio: tempoRatio,
          is_default: false,
          status: "processing",
        },
      ]);
    }

    // Register the version with the backend so it is tracked in _in_progress.
    // This ensures list_versions returns a "processing" entry when the user
    // navigates away and back — allowing polling to restart automatically.
    // Non-fatal: a network failure here must not abort the audio load.
    try {
      await api.createVersion(activeSong.id, {
        pitch_semitones: pitchSemitones,
        tempo_ratio: tempoRatio,
      });
    } catch {
      // intentionally swallowed
    }

    try {
      await fetchAndDecodeStems(pitchSemitones, tempoRatio);
      if (requestId !== loadRequestRef.current) return;
      setActiveVersion(pitchSemitones, tempoRatio);
      persistLastSelectedVersion(activeSong.id, pitchSemitones, tempoRatio);
      if (requestId === loadRequestRef.current && wasPlaying) playAll(savedOffset);
    } catch (e) {
      console.error("Apply failed:", e);
      if (requestId === loadRequestRef.current) {
        setLoadError((e as Error).message ?? "Failed to load stems.");
      }
    } finally {
      if (requestId === loadRequestRef.current) {
        await fetchVersions();
        setIsLoading(false);
      }
    }
  };

  const handleReset = async () => {
    setPitch(0);
    setTempo(100);
    if (!activeSong || splitPending) return;
    const wasPlaying = isPlaying;
    const savedOffset = getCurrentPos();
    const requestId = beginLoadRequest();
    stopAll();
    setActiveVersion(0, 1.0);
    persistLastSelectedVersion(activeSong.id, 0, 1.0);
    setIsLoading(true);
    setLoadError(null);
    try {
      await fetchAndDecodeStems(0, 1);
      if (requestId !== loadRequestRef.current) return;
      await fetchVersions();
      if (requestId === loadRequestRef.current && wasPlaying) playAll(savedOffset);
    } catch (e) {
      console.error("Reset failed:", e);
      if (requestId === loadRequestRef.current) {
        setLoadError((e as Error).message ?? "Failed to load stems.");
      }
    } finally {
      if (requestId === loadRequestRef.current) setIsLoading(false);
    }
  };

  const handlePrecalculate = async () => {
    if (!activeSong) return;
    const pitchSemitones = pitch;
    const tempoRatio = tempo / 100;
    setIsPrecalculating(true);

    // Optimistically add the version to the list immediately so it is visible
    // in the UI before the server has written any processed files to disk.
    const currentVersions = usePlayerStore.getState().versions;
    if (
      !currentVersions.some(
        (v) => v.pitch_semitones === pitchSemitones && v.tempo_ratio === tempoRatio,
      )
    ) {
      setVersions([
        ...currentVersions,
        {
          pitch_semitones: pitchSemitones,
          tempo_ratio: tempoRatio,
          is_default: false,
          status: "processing",
        },
      ]);
    }
    startVersionPolling();

    try {
      await api.createVersion(activeSong.id, {
        pitch_semitones: pitchSemitones,
        tempo_ratio: tempoRatio,
      });
    } catch (e) {
      console.error("Precalculate failed:", e);
    } finally {
      await fetchVersions();
      setIsPrecalculating(false);
    }
  };

  const handleSelectVersion = async (vPitch: number, vTempo: number) => {
    const s = usePlayerStore.getState();
    if (
      !s.isOriginalActive &&
      activeVersion.pitch === vPitch &&
      activeVersion.tempo === vTempo
    )
      return;
    const wasPlaying = isPlaying;
    const savedOffset = getCurrentPos();
    const requestId = beginLoadRequest();
    stopAll();
    setPitch(vPitch);
    setTempo(Math.round(vTempo * 100));
    setActiveVersion(vPitch, vTempo);
    if (activeSong) persistLastSelectedVersion(activeSong.id, vPitch, vTempo);
    setIsLoading(true);
    setLoadError(null);
    try {
      await fetchAndDecodeStems(vPitch, vTempo);
      if (requestId === loadRequestRef.current && wasPlaying) playAll(savedOffset);
    } catch (e) {
      console.error("Select version failed:", e);
      if (requestId === loadRequestRef.current) {
        setLoadError((e as Error).message ?? "Failed to load stems.");
      }
    } finally {
      if (requestId === loadRequestRef.current) setIsLoading(false);
    }
  };

  // -----------------------------------------------------------------------
  // Load song (called from App when a song is selected from the list)
  // -----------------------------------------------------------------------
  // This effect runs whenever activeSong changes to load stems
  const prevSongId = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSong) {
      if (prevSongId.current === null) return;
      prevSongId.current = null;
      beginLoadRequest();
      stopVersionPolling();
      stopAll();
      eng.clearStemNodes();
      eng.clearOriginalNode();
      setVersions([]);
      setIsLoading(false);
      setLoadError(null);
      return;
    }
    if (prevSongId.current === activeSong.id) return;
    prevSongId.current = activeSong.id;

    stopVersionPolling();
    stopAll();
    setPitch(0);
    setTempo(100);
    setActiveVersion(0, 1.0);
    setLoopEnabled(false);
    setLoopStart(null);
    setLoopEnd(null);
    setLoopHistory(readLoopHistory(activeSong.id));
    initStemControls(activeSong.stems);
    setVersions([]);

    const requestId = beginLoadRequest();
    setIsLoading(true);
    void (async () => {
      let preferred: LastSelectedVersion = { pitch: 0, tempo: 1.0, isOriginal: true };
      try {
        const versionsData = await api.getVersions(activeSong.id);
        if (requestId !== loadRequestRef.current) return;
        applyVersions(versionsData.versions);
        preferred = resolvePreferredVersion(activeSong.id, versionsData.versions);
      } catch {
        if (requestId !== loadRequestRef.current) return;
        stopVersionPolling();
      }

      if (requestId !== loadRequestRef.current) return;

      if (preferred.isOriginal) {
        setIsOriginalActive(true);
        persistLastSelectedVersion(activeSong.id, 0, 1.0, true);
        try {
          await fetchAndDecodeOriginal();
        } catch (e) {
          console.error("Initial original load failed:", e);
          if (requestId === loadRequestRef.current) {
            setLoadError((e as Error).message ?? "Failed to load original audio.");
          }
        } finally {
          if (requestId === loadRequestRef.current) setIsLoading(false);
        }
      } else {
        const targetPitch = preferred.pitch;
        const targetTempo = preferred.tempo;
        setPitch(targetPitch);
        setTempo(Math.round(targetTempo * 100));
        setActiveVersion(targetPitch, targetTempo);
        persistLastSelectedVersion(activeSong.id, targetPitch, targetTempo);
        try {
          await fetchAndDecodeStems(targetPitch, targetTempo);
        } catch (e) {
          console.error("Initial stem load failed:", e);
          if (requestId === loadRequestRef.current) {
            setLoadError((e as Error).message ?? "Failed to load stems.");
          }
        } finally {
          if (requestId === loadRequestRef.current) setIsLoading(false);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSong?.id]);

  useEffect(() => {
    if (!activeSong || !splitPending) return;
    const timer = window.setInterval(async () => {
      try {
        const song = await api.getSong(activeSong.id);
        if (!isStillActive(song.id)) return;
        updateSong(song);
        setActiveSong(song);
      } catch {
        // try again on the next tick
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [activeSong?.id, splitPending]);

  const awaitedSplitRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSong) return;
    if (splitPending) {
      awaitedSplitRef.current = activeSong.id;
    } else if (awaitedSplitRef.current === activeSong.id && activeSong.status === "ready") {
      awaitedSplitRef.current = null;
      initStemControls(activeSong.stems);
      void fetchVersions();
    } else if (awaitedSplitRef.current === activeSong.id) {
      awaitedSplitRef.current = null;
      stopVersionPolling();
      setVersions([]);
    }
  }, [activeSong?.id, activeSong?.status]);

  if (!activeSong) {
    // Always render in DOM for E2E compatibility; hidden state via className
    return (
      <section id="player-section" className="card hidden">
        <h2 id="player-title" />
        {/* Sliders must be in DOM for E2E to_be_attached() checks */}
        <div style={{ display: "none" }}>
          <input id="pitch-slider" type="range" min={-12} max={12} readOnly />
          <input id="tempo-slider" type="range" min={25} max={200} readOnly />
          <button id="apply-btn" />
          <button id="precalculate-btn" />
          <button id="reset-btn" />
          <button id="play-pause-btn" />
          <button id="stop-btn" />
        </div>
      </section>
    );
  }

  return (
    <section id="player-section" className="card">
      <h2 id="player-title" className="player-song-title">
        <span className="song-artist">{getSongArtist(activeSong)}</span>
        <span className="song-title">{getSongTitle(activeSong)}</span>
      </h2>

      <div className="controls-section">
        <div
          className="collapsible-header"
          onClick={() => setControlsCollapsed(!controlsCollapsed)}
        >
          <h3 className="sub-section-heading">Pitch &amp; Tempo</h3>
          <button
            className="collapsible-toggle"
            aria-label={controlsCollapsed ? "Expand pitch and tempo" : "Collapse pitch and tempo"}
          >
            <span className={`chevron${controlsCollapsed ? " collapsed" : ""}`}>▼</span>
          </button>
        </div>
        <div className={`collapsible-body ${controlsCollapsed ? "collapsed" : "expanded"}`}>
          <GlobalControls
            onApply={handleApply}
            onReset={handleReset}
            onPrecalculate={handlePrecalculate}
            isPrecalculating={isPrecalculating}
          />
        </div>
      </div>

      {loadError && (
        <p className="load-error" role="alert">
          {loadError}
        </p>
      )}

      <VersionsPicker onSelectVersion={handleSelectVersion} onSelectOriginal={handleSelectOriginal} />

      {!isOriginalActive && (
      <div className="stems-section">
        <div
          className="collapsible-header"
          onClick={() => setStemsCollapsed(!stemsCollapsed)}
        >
          <h3 className="sub-section-heading">Stem Volumes</h3>
          <button
            className="collapsible-toggle"
            aria-label={stemsCollapsed ? "Expand stem volumes" : "Collapse stem volumes"}
          >
            <span className={`chevron${stemsCollapsed ? " collapsed" : ""}`}>▼</span>
          </button>
        </div>
        <div className={`collapsible-body ${stemsCollapsed ? "collapsed" : "expanded"}`}>
          <StemsStack
            stems={activeSong.stems}
            loading={isLoading}
          />
        </div>
      </div>
      )}

      {createPortal(
        <PlaybackBar
          onPlayPause={handlePlayPause}
          onStop={handleStop}
          onSeek={handleSeek}
          onSeekRelative={handleSeekRelative}
          onBack={handleBack}
        />,
        document.getElementById("playback-bar-portal") ?? document.body,
      )}

      <LoopSection
        onLoopToggle={handleLoopToggle}
        onLoopSetA={handleLoopSetA}
        onLoopSetB={handleLoopSetB}
        onLoopClear={handleLoopClear}
        onLoopClearA={handleLoopClearA}
        onLoopClearB={handleLoopClearB}
        onLoopSetAValue={handleLoopSetAValue}
        onLoopSetBValue={handleLoopSetBValue}
        onLoopAdjustA={handleLoopAdjustA}
        onLoopAdjustB={handleLoopAdjustB}
        onLoopShift={handleLoopShift}
        onAddCurrentToHistory={handleAddCurrentToHistory}
        onRemoveCurrentInterval={handleRemoveCurrentInterval}
        onRestoreHistoryItem={handleRestoreHistoryItem}
        onRemoveHistoryItem={handleRemoveHistoryItem}
        onClearLoopHistory={handleClearLoopHistory}
        onRenameHistoryItem={handleRenameHistoryItem}
      />
    </section>
  );
}
