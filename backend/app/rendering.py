"""Rendering, status and deletion of song versions.

A version is all stems of a song at one pitch and tempo.  Every rubberband run
goes through :class:`VersionRenderer`, which guarantees that

* each stem is rendered at most once at a time,
* a rendered file appears under its final name only once it is complete,
* at most *max_workers* renders run at once, awaited ones first,
* a deletion wins over renders that are still queued or running,
* a version requested before its song is split is rendered afterwards.
"""

from __future__ import annotations

import heapq
import itertools
import logging
import threading
import uuid
from collections.abc import Callable
from concurrent.futures import Future
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from backend.app.audio_processor import AudioProcessorError
from backend.app.models import Song, SongStatus, StemName, VersionStatus
from backend.app.storage import SongStorage

logger = logging.getLogger(__name__)

_AWAITED = 0
_BACKGROUND = 1

# (song_id, version tag)
VersionKey = tuple[str, str]
JobKey = tuple[str, str, StemName]


class Processor(Protocol):
    def process(
        self,
        input_path: Path,
        output_path: Path,
        pitch_semitones: float = 0.0,
        tempo_ratio: float = 1.0,
    ) -> Path: ...


class VersionDeletedError(Exception):
    """Raised to waiting callers when a render is abandoned."""


@dataclass
class _Job:
    song_id: str
    tag: str
    stem: StemName
    pitch: float
    tempo: float
    priority: int
    future: Future[Path] = field(default_factory=Future)
    started: bool = False
    cancelled: bool = False

    @property
    def key(self) -> JobKey:
        return (self.song_id, self.tag, self.stem)

    @property
    def version(self) -> VersionKey:
        return (self.song_id, self.tag)


def _is_default(pitch: float, tempo: float) -> bool:
    return pitch == 0.0 and tempo == 1.0


class VersionRenderer:
    def __init__(
        self,
        storage: SongStorage,
        processor: Processor,
        *,
        max_workers: int,
        max_versions: int,
    ) -> None:
        self._storage = storage
        self.processor = processor
        self._max_workers = max_workers
        self._max_versions = max_versions
        self._lock = threading.Condition(threading.RLock())
        self._jobs: dict[JobKey, _Job] = {}
        # Entries may be stale: a job whose priority was raised is queued twice.
        self._queue: list[tuple[int, int, _Job]] = []
        self._order = itertools.count()
        self._failed: set[VersionKey] = set()
        # Requested while the song was being split: (pitch, tempo) by song.
        self._deferred: dict[str, set[tuple[float, float]]] = {}
        self._workers: list[threading.Thread] = []
        self._closed = False

    # ------------------------------------------------------------------
    # Rendering
    # ------------------------------------------------------------------

    def render_stem(
        self, song_id: str, stem: StemName, pitch: float, tempo: float
    ) -> Future[Path]:
        """Return a future for the audio file of one stem of a version.

        If the stem still has to be rendered, the rest of its version is
        rendered too.
        """
        with self._lock:
            if _is_default(pitch, tempo):
                return _done(self._storage.stem_path(song_id, stem))
            output = self._storage.processed_path(song_id, stem, pitch, tempo)
            if output.exists():
                song = self._storage.load_song(song_id)
                if song is not None and self._is_complete(song, pitch, tempo):
                    self._storage.touch_version(song_id, pitch, tempo)
                return _done(output)
            job = self._submit(song_id, stem, pitch, tempo, _AWAITED)
            song = self._storage.load_song(song_id)
            for other in song.stems if song else []:
                path = self._storage.processed_path(song_id, other, pitch, tempo)
                if other != stem and not path.exists():
                    self._submit(song_id, other, pitch, tempo, _BACKGROUND)
            return job.future

    def render_version(self, song_id: str, pitch: float, tempo: float) -> VersionStatus:
        """Queue whatever is missing of a version, without waiting for it."""
        with self._lock:
            song = self._storage.load_song(song_id)
            if _is_default(pitch, tempo) or song is None:
                return VersionStatus.READY
            if song.status in (SongStatus.QUEUED, SongStatus.SPLITTING):
                self._deferred.setdefault(song_id, set()).add((pitch, tempo))
                return VersionStatus.PROCESSING
            if self._is_complete(song, pitch, tempo):
                self._storage.touch_version(song_id, pitch, tempo)
                return VersionStatus.READY
            for stem in song.stems:
                path = self._storage.processed_path(song_id, stem, pitch, tempo)
                if not path.exists():
                    self._submit(song_id, stem, pitch, tempo, _BACKGROUND)
            return VersionStatus.PROCESSING

    def split_finished(self, song_id: str) -> None:
        """Render what was requested during the split, unless the split failed."""
        with self._lock:
            requested = self._deferred.pop(song_id, set())
            song = self._storage.load_song(song_id)
            if song is None or song.status != SongStatus.READY:
                return
            for pitch, tempo in requested:
                self.render_version(song_id, pitch, tempo)

    # ------------------------------------------------------------------
    # Status
    # ------------------------------------------------------------------

    def status(self, song_id: str, pitch: float, tempo: float) -> VersionStatus:
        with self._lock:
            if (pitch, tempo) in self._deferred.get(song_id, ()):
                return VersionStatus.PROCESSING
            status = self._storage.version_status(song_id, pitch, tempo)
            if status == VersionStatus.READY or _is_default(pitch, tempo):
                return VersionStatus.READY
            tag = self._storage.version_tag(pitch, tempo)
            if self._pending((song_id, tag)):
                return VersionStatus.PROCESSING
            return status

    def versions(self, song_id: str) -> list[tuple[float, float, VersionStatus]]:
        """Return the saved and in-progress versions, without the default one."""
        with self._lock:
            pairs = self._storage.list_versions(song_id)
            pairs += [
                (job.pitch, job.tempo)
                for job in self._jobs.values()
                if job.song_id == song_id
            ]
            pairs += self._deferred.get(song_id, ())
            return [
                (pitch, tempo, self.status(song_id, pitch, tempo))
                for pitch, tempo in dict.fromkeys(pairs)
                if not _is_default(pitch, tempo)
            ]

    def failed(self, song_id: str, pitch: float, tempo: float) -> bool:
        """Whether the last attempt at this version failed (until restart)."""
        with self._lock:
            return (song_id, self._storage.version_tag(pitch, tempo)) in self._failed

    # ------------------------------------------------------------------
    # Deletion and housekeeping
    # ------------------------------------------------------------------

    def delete_version(self, song_id: str, pitch: float, tempo: float) -> bool:
        with self._lock:
            tag = self._storage.version_tag(pitch, tempo)
            cancelled = self._cancel(lambda job: job.version == (song_id, tag))
            self._failed.discard((song_id, tag))
            deleted = self._storage.delete_version(song_id, pitch, tempo)
            return cancelled or deleted > 0

    def delete_song(self, song_id: str) -> bool:
        with self._lock:
            self._cancel(lambda job: job.song_id == song_id)
            self._failed = {v for v in self._failed if v[0] != song_id}
            self._deferred.pop(song_id, None)
            return self._storage.delete_song(song_id)

    def remove_leftovers(self) -> None:
        """Delete temporary files and incomplete versions from earlier runs.

        Only safe while nothing is being rendered, i.e. at startup.
        """
        for song in self._storage.list_songs():
            self._storage.remove_incomplete_versions(song.id, song.stems)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._cancel(lambda job: True)
            self._lock.notify_all()

    # ------------------------------------------------------------------
    # Internals
    # ------------------------------------------------------------------

    def _is_complete(self, song: Song, pitch: float, tempo: float) -> bool:
        return all(
            self._storage.processed_path(song.id, stem, pitch, tempo).exists()
            for stem in song.stems
        )

    def _pending(self, version: VersionKey) -> bool:
        return any(job.version == version for job in self._jobs.values())

    def _submit(
        self, song_id: str, stem: StemName, pitch: float, tempo: float, priority: int
    ) -> _Job:
        tag = self._storage.version_tag(pitch, tempo)
        self._failed.discard((song_id, tag))
        job = self._jobs.get((song_id, tag, stem))
        if job is None:
            job = _Job(song_id, tag, stem, pitch, tempo, priority)
            self._jobs[job.key] = job
        elif job.started or job.priority <= priority:
            return job
        job.priority = priority
        heapq.heappush(self._queue, (priority, next(self._order), job))
        self._start_workers()
        self._lock.notify()
        return job

    def _cancel(self, matches: Callable[[_Job], bool]) -> bool:
        jobs = [job for job in self._jobs.values() if matches(job)]
        for job in jobs:
            job.cancelled = True
            del self._jobs[job.key]
            # A running job is failed by its worker once rubberband returns.
            if not job.started:
                job.future.set_exception(VersionDeletedError())
        return bool(jobs)

    def _start_workers(self) -> None:
        while len(self._workers) < self._max_workers:
            worker = threading.Thread(target=self._work, daemon=True)
            self._workers.append(worker)
            worker.start()

    def _next_job(self) -> _Job | None:
        with self._lock:
            while not self._closed:
                while self._queue:
                    _, _, job = heapq.heappop(self._queue)
                    if not job.started and not job.cancelled:
                        job.started = True
                        return job
                self._lock.wait()
            return None

    def _work(self) -> None:
        while job := self._next_job():
            self._run(job)

    def _run(self, job: _Job) -> None:
        tmp: Path | None = None
        error: Exception | None = None
        try:
            with self._lock:
                if job.cancelled:
                    raise VersionDeletedError
                output = self._storage.processed_path(
                    job.song_id, job.stem, job.pitch, job.tempo
                )
            tmp = output.with_name(f"{output.stem}.{uuid.uuid4().hex}.tmp")
            source = self._storage.stem_path(job.song_id, job.stem)
            if not source.exists():
                raise AudioProcessorError(f"Stem file missing: {source}")
            self.processor.process(
                source, tmp, pitch_semitones=job.pitch, tempo_ratio=job.tempo
            )
        except Exception as exc:
            error = exc

        with self._lock:
            try:
                if not job.cancelled and error is None and tmp is not None:
                    tmp.replace(output)
            except OSError as exc:
                error = AudioProcessorError(f"No output was rendered: {exc}")
            if tmp is not None:
                tmp.unlink(missing_ok=True)

            if job.cancelled:
                # rubberband may have recreated the directory of a deleted song.
                if self._storage.load_song(job.song_id) is None:
                    self._storage.delete_song(job.song_id)
                job.future.set_exception(VersionDeletedError())
                return

            del self._jobs[job.key]
            if error is not None:
                logger.error(
                    "Rendering failed for %s/%s", job.song_id, job.stem, exc_info=error
                )
                self._failed.add(job.version)
            if not self._pending(job.version):
                self._finish_version(job)
            if error is None:
                job.future.set_result(output)
            else:
                job.future.set_exception(error)

    def _finish_version(self, job: _Job) -> None:
        song = self._storage.load_song(job.song_id)
        if song is None or not self._is_complete(song, job.pitch, job.tempo):
            return
        try:
            self._storage.touch_version(job.song_id, job.pitch, job.tempo)
            self._storage.evict_global_lru(self._max_versions)
        except OSError:
            logger.exception("Failed to record version %s of %s", job.tag, job.song_id)


def _done(path: Path) -> Future[Path]:
    future: Future[Path] = Future()
    future.set_result(path)
    return future
