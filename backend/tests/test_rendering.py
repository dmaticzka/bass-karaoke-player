"""Tests for version rendering, through the VersionRenderer interface."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from backend.app.audio_processor import AudioProcessorError
from backend.app.models import SongStatus, StemName, VersionStatus
from backend.app.rendering import VersionDeletedError, VersionRenderer
from backend.app.storage import SongStorage

STEMS = list(StemName)
TIMEOUT = 5


class FakeProcessor:
    """Records renders; can be paused and told to fail particular stems."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, float, float]] = []
        self.outputs: list[Path] = []
        self.fail: set[str] = set()
        self.gate = threading.Event()
        self.gate.set()

    def process(
        self,
        input_path: Path,
        output_path: Path,
        pitch_semitones: float = 0.0,
        tempo_ratio: float = 1.0,
    ) -> Path:
        self.calls.append((input_path.stem, pitch_semitones, tempo_ratio))
        self.outputs.append(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(b"partial")
        assert self.gate.wait(TIMEOUT)
        if input_path.stem in self.fail:
            raise AudioProcessorError("boom")
        output_path.write_bytes(b"rendered")
        return output_path


def wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + TIMEOUT
    while not condition():
        assert time.monotonic() < deadline, "condition not met in time"
        time.sleep(0.005)


def make_song(storage: SongStorage) -> str:
    song = storage.create_song("song.mp3")
    storage.update_status(song.id, SongStatus.READY, stems=STEMS)
    for stem in STEMS:
        path = storage.stem_path(song.id, stem)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"stem")
    return song.id


@pytest.fixture()
def storage(tmp_path: Path) -> SongStorage:
    return SongStorage(tmp_path)


@pytest.fixture()
def processor() -> FakeProcessor:
    return FakeProcessor()


@pytest.fixture()
def renderer(
    storage: SongStorage, processor: FakeProcessor
) -> Iterator[VersionRenderer]:
    instance = VersionRenderer(storage, processor, max_workers=1, max_versions=50)
    yield instance
    processor.gate.set()
    instance.close()


def ready(renderer: VersionRenderer, song_id: str, pitch: float) -> bool:
    return renderer.status(song_id, pitch, 1.0) == VersionStatus.READY


def test_requesting_one_stem_renders_the_whole_version(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    path = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0).result(TIMEOUT)
    assert path.read_bytes() == b"rendered"
    wait_until(lambda: ready(renderer, song_id, 2.0))
    assert len(processor.calls) == len(STEMS)
    assert processor.calls[0][0] == "bass"
    wait_until(lambda: storage.list_versions(song_id) == [(2.0, 1.0)])


def test_output_appears_only_when_complete(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    future = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    wait_until(lambda: len(processor.calls) == 1)
    assert not storage.processed_path(song_id, StemName.BASS, 2.0, 1.0).exists()
    assert processor.outputs[0].suffix == ".tmp"
    assert renderer.status(song_id, 2.0, 1.0) == VersionStatus.PROCESSING
    assert renderer.versions(song_id) == [(2.0, 1.0, VersionStatus.PROCESSING)]
    processor.gate.set()
    assert future.result(TIMEOUT).exists()


def test_concurrent_requests_share_one_render(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    assert renderer.render_version(song_id, 2.0, 1.0) == VersionStatus.PROCESSING
    first = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    second = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    processor.gate.set()
    first.result(TIMEOUT)
    second.result(TIMEOUT)
    wait_until(lambda: ready(renderer, song_id, 2.0))
    assert len(processor.calls) == len(STEMS)


def test_awaited_stem_jumps_the_queue(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    renderer.render_version(song_id, 2.0, 1.0)
    wait_until(lambda: len(processor.calls) == 1)
    renderer.render_version(song_id, 3.0, 1.0)
    future = renderer.render_stem(song_id, StemName.OTHER, 3.0, 1.0)
    processor.gate.set()
    future.result(TIMEOUT)
    assert processor.calls[1] == ("other", 3.0, 1.0)


def test_default_version_is_the_split_stems(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    future = renderer.render_stem(song_id, StemName.BASS, 0.0, 1.0)
    assert future.result(TIMEOUT) == storage.stem_path(song_id, StemName.BASS)
    assert renderer.render_version(song_id, 0.0, 1.0) == VersionStatus.READY
    assert processor.calls == []


def test_partial_failure_keeps_successful_stems_and_can_be_retried(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.fail = {"bass"}
    renderer.render_version(song_id, 2.0, 1.0)
    wait_until(lambda: renderer.failed(song_id, 2.0, 1.0))
    assert renderer.status(song_id, 2.0, 1.0) == VersionStatus.PARTIAL
    assert storage.list_versions(song_id) == []
    assert not list(storage.processed_output_dir(song_id).glob("*.tmp"))

    processor.fail = set()
    processor.calls.clear()
    renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0).result(TIMEOUT)
    assert processor.calls == [("bass", 2.0, 1.0)]
    assert not renderer.failed(song_id, 2.0, 1.0)
    wait_until(lambda: ready(renderer, song_id, 2.0))


def test_failure_reaches_the_waiting_caller(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.fail = {"bass"}
    future = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    with pytest.raises(AudioProcessorError):
        future.result(TIMEOUT)


def test_delete_wins_over_a_render_in_progress(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    running = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    queued = renderer.render_stem(song_id, StemName.DRUMS, 2.0, 1.0)
    wait_until(lambda: len(processor.calls) == 1)

    assert renderer.delete_version(song_id, 2.0, 1.0)
    processor.gate.set()

    for future in (running, queued):
        with pytest.raises(VersionDeletedError):
            future.result(TIMEOUT)
    assert list(storage.processed_output_dir(song_id).glob("*.mp3")) == []
    assert renderer.versions(song_id) == []


def test_deleting_a_song_during_a_render_leaves_nothing_behind(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    future = renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    wait_until(lambda: len(processor.calls) == 1)
    assert renderer.delete_song(song_id)
    processor.gate.set()
    with pytest.raises(VersionDeletedError):
        future.result(TIMEOUT)
    assert not (storage.songs_dir / song_id).exists()


def test_deleting_something_unknown_reports_false(
    renderer: VersionRenderer, storage: SongStorage
) -> None:
    assert not renderer.delete_version(make_song(storage), 5.0, 1.0)
    assert not renderer.delete_song("ghost")


def test_old_versions_are_evicted_after_any_render(
    storage: SongStorage, processor: FakeProcessor
) -> None:
    renderer = VersionRenderer(storage, processor, max_workers=1, max_versions=1)
    song_id = make_song(storage)
    for pitch in (1.0, 2.0):
        renderer.render_stem(song_id, StemName.BASS, pitch, 1.0).result(TIMEOUT)
        wait_until(lambda p=pitch: (p, 1.0) in storage.list_versions(song_id))
    wait_until(lambda: storage.list_versions(song_id) == [(2.0, 1.0)])
    renderer.close()


def test_leftovers_are_removed_but_complete_and_default_files_kept(
    renderer: VersionRenderer, storage: SongStorage
) -> None:
    song_id = make_song(storage)
    for stem in STEMS:
        storage.processed_path(song_id, stem, 1.0, 1.0).write_bytes(b"x")
    storage.touch_version(song_id, 1.0, 1.0)
    incomplete = storage.processed_path(song_id, StemName.BASS, 2.0, 1.0)
    incomplete.write_bytes(b"x")
    storage.touch_version(song_id, 2.0, 1.0)
    default = storage.processed_path(song_id, StemName.BASS, 0.0, 1.0)
    default.write_bytes(b"x")
    stray = incomplete.parent / "bass.abc.tmp"
    stray.write_bytes(b"x")

    renderer.remove_leftovers()

    assert not incomplete.exists()
    assert not stray.exists()
    assert default.exists()
    assert storage.list_versions(song_id) == [(1.0, 1.0)]
    assert ready(renderer, song_id, 1.0)


def test_close_fails_queued_renders(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    processor.gate.clear()
    renderer.render_stem(song_id, StemName.BASS, 2.0, 1.0)
    queued = renderer.render_stem(song_id, StemName.DRUMS, 2.0, 1.0)
    wait_until(lambda: len(processor.calls) == 1)
    renderer.close()
    with pytest.raises(VersionDeletedError):
        queued.result(TIMEOUT)


def test_version_requested_during_splitting_is_rendered_afterwards(
    renderer: VersionRenderer, storage: SongStorage, processor: FakeProcessor
) -> None:
    song_id = make_song(storage)
    storage.update_status(song_id, SongStatus.SPLITTING)
    assert renderer.render_version(song_id, 2.0, 1.0) == VersionStatus.PROCESSING
    assert renderer.versions(song_id) == [(2.0, 1.0, VersionStatus.PROCESSING)]
    assert processor.calls == []

    storage.update_status(song_id, SongStatus.READY)
    renderer.split_finished(song_id)

    wait_until(lambda: ready(renderer, song_id, 2.0))
    assert len(processor.calls) == len(STEMS)


@pytest.mark.parametrize("outcome", ["failed", "deleted"])
def test_deferred_version_is_dropped(
    renderer: VersionRenderer,
    storage: SongStorage,
    processor: FakeProcessor,
    outcome: str,
) -> None:
    song_id = make_song(storage)
    storage.update_status(song_id, SongStatus.QUEUED)
    renderer.render_version(song_id, 2.0, 1.0)
    if outcome == "failed":
        storage.update_status(song_id, SongStatus.ERROR)
    else:
        renderer.delete_song(song_id)
    renderer.split_finished(song_id)
    assert renderer.versions(song_id) == []
    assert processor.calls == []
