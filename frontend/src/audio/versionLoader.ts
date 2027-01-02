/**
 * Loads a version, or the original, of a song into the player.
 *
 * The audio that is already loaded stays in place until its replacement has
 * arrived completely, so a failed or abandoned load changes nothing.  Only the
 * newest request takes effect.
 */

import { api } from "../api/client";
import { usePlayerStore } from "../store/playerStore";
import type { Song, StemName } from "../types";
import * as audioCache from "./audioCache";
import * as eng from "./engine";

export type Target =
  | { kind: "original" }
  | { kind: "version"; pitch: number; tempo: number };

interface Dependencies {
  transport: {
    isPlaying: () => boolean;
    pause: () => void;
    resume: () => void;
  };
  isOnline: () => boolean;
  /** Called once loading a rendered version succeeded, failed or was abandoned. */
  onSettled: () => void;
}

const PREFERENCES_KEY = "bass-karaoke-player:last-selected-versions";

const readPreferences = (): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** What was last loaded successfully for a song. */
export function readPreference(songId: string): Target | null {
  const saved = readPreferences()[songId];
  if (!saved || typeof saved !== "object") return null;
  const { isOriginal, pitch, tempo } = saved as Record<string, unknown>;
  if (isOriginal === true) return { kind: "original" };
  if (typeof pitch !== "number" || typeof tempo !== "number") return null;
  return { kind: "version", pitch, tempo };
}

const savePreference = (songId: string, target: Target): void => {
  const entry =
    target.kind === "original"
      ? { pitch: 0, tempo: 1.0, isOriginal: true }
      : { pitch: target.pitch, tempo: target.tempo };
  try {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ ...readPreferences(), [songId]: entry }),
    );
  } catch {
    // ignore
  }
};

const sameTarget = (a: Target, b: Target): boolean =>
  a.kind === "original" || b.kind === "original"
    ? a.kind === b.kind
    : a.pitch === b.pitch && a.tempo === b.tempo;

const isRendered = (target: Target | null): boolean =>
  target?.kind === "version" && (target.pitch !== 0 || target.tempo !== 1);

export function createVersionLoader({ transport, isOnline, onSettled }: Dependencies) {
  let request = 0;
  let loaded: Target | null = null;
  let resumeAfterLoad = false;
  const store = usePlayerStore;

  const finish = () => store.setState({ pendingTarget: null, isLoading: false });

  const decode = async (url: string): Promise<AudioBuffer> =>
    eng.getOrCreateCtx().decodeAudioData(await audioCache.fetchWithCache(url));

  const stemUrls = async (song: Song, pitch: number, tempo: number): Promise<string[]> => {
    if (pitch === 0 && tempo === 1) {
      return song.stems.map((stem) => api.stemUrl(song.id, stem as StemName));
    }
    const urls = song.stems.map((stem) =>
      api.processedStemUrl(song.id, stem as StemName, pitch, tempo),
    );
    if (!isOnline() && !(await audioCache.hasCached(urls))) {
      throw new Error(
        "This version is not available offline. Load it while connected to the internet first.",
      );
    }
    return urls;
  };

  /** Fetch everything first, and return a function that swaps it in. */
  const prepare = async (song: Song, target: Target): Promise<() => void> => {
    if (target.kind === "original") {
      const audio = await decode(api.originalAudioUrl(song.id));
      return () => {
        eng.clearStemNodes();
        eng.clearOriginalNode();
        eng.wireOriginalNode(audio);
        store.setState({
          isOriginalActive: true,
          activeVersion: { pitch: 0, tempo: 1.0 },
          duration: eng.getDuration(),
        });
      };
    }
    const { pitch, tempo } = target;
    const urls = await stemUrls(song, pitch, tempo);
    const buffers = await Promise.all(urls.map(decode));
    return () => {
      eng.clearStemNodes();
      eng.clearOriginalNode();
      const { stemVolumes, stemMuted, stemEq, globalEq } = store.getState();
      song.stems.forEach((stem, i) => {
        const volume = stemMuted[stem] ? 0 : (stemVolumes[stem] ?? 1);
        eng.wireStemNode(stem as StemName, buffers[i]!, volume, stemEq[stem] ?? globalEq);
      });
      store.setState({
        isOriginalActive: false,
        activeVersion: { pitch, tempo },
        pitch,
        tempo: Math.round(tempo * 100),
        duration: eng.getDuration() * tempo,
      });
    };
  };

  /** Give up on the pending load and return to what is loaded. */
  const abandon = () => {
    const pending = store.getState().pendingTarget;
    request += 1;
    finish();
    if (isRendered(pending)) onSettled();
  };

  return {
    async load(song: Song, target: Target): Promise<void> {
      const pending = store.getState().pendingTarget;
      if (pending && sameTarget(pending, target)) return;
      if (loaded && sameTarget(loaded, target)) {
        if (!pending) return;
        abandon();
        if (resumeAfterLoad) transport.resume();
        return;
      }
      // A replaced request has already paused: keep what it remembered.
      if (!pending) resumeAfterLoad = transport.isPlaying();
      transport.pause();
      const id = ++request;
      store.setState({ pendingTarget: target, isLoading: true, loadError: null });
      try {
        const swapIn = await prepare(song, target);
        if (id !== request) return;
        swapIn();
        loaded = target;
        savePreference(song.id, target);
        finish();
        if (resumeAfterLoad) transport.resume();
      } catch (e) {
        if (id !== request) return;
        console.error("Loading failed:", e);
        store.setState({ loadError: (e as Error).message || "Failed to load audio." });
        finish();
      }
      if (isRendered(target)) onSettled();
    },

    /** The user wants to play now. Returns false if there is nothing to play. */
    interrupt(): boolean {
      if (!loaded) return false;
      if (store.getState().pendingTarget) abandon();
      return true;
    },

    /** Do not start playing when the pending load finishes. */
    stayPaused(): void {
      resumeAfterLoad = false;
    },

    /** Forget the loaded song. Returns a token for {@link isCurrent}. */
    reset(): number {
      loaded = null;
      resumeAfterLoad = false;
      store.setState({ loadError: null });
      finish();
      return ++request;
    },

    /** Whether nothing has been requested or reset since *token* was issued. */
    isCurrent: (token: number): boolean => token === request,
  };
}
