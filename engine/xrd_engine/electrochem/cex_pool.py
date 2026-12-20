"""Spawn-safe, read-only LAND workers. Only the parent owns the cache and file index."""

from __future__ import annotations

import ctypes
import hashlib
import multiprocessing
import os
import threading
from concurrent.futures import Future, ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from ..services.data_store import sha256_of_file
from .cex_native import CexError, LandCex
from .ec_cache import extract_cex_tier1, normalize_path_key, quick_fingerprint

_IDLE_SECONDS = 90
_CHANGED = "CEX 正在写入，暂未能获得一致的快照，请稍后重试"


def worker_count() -> int:
    try:
        count = int(os.getenv("XRD_CEX_WORKERS", ""))
    except ValueError:
        count = max(4, (os.cpu_count() or 4) // 2)
    return min(8, max(1, count))


def signature(st: os.stat_result) -> tuple:
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns


def copy_snapshot(source: Path, target: Path, before: os.stat_result, expected: str | None) -> str:
    """Hash the exact bytes copied, rejecting replacement, append and unstable snapshots."""
    digest = hashlib.sha256()
    stamp = signature(before)
    with source.open("rb") as src, target.open("xb") as dst:
        if signature(os.fstat(src.fileno())) != stamp:
            raise CexError(_CHANGED)
        while block := src.read(1 << 20):
            dst.write(block)
            digest.update(block)
        if dst.tell() != before.st_size or signature(os.fstat(src.fileno())) != stamp:
            raise CexError(_CHANGED)
    actual = digest.hexdigest()
    if signature(source.stat()) != stamp or (expected is not None and expected != actual):
        raise CexError(_CHANGED)
    return actual


@dataclass(frozen=True)
class Candidate:
    path: Path
    stamp: tuple
    fp: str
    digest: str

    @classmethod
    def read(cls, path: Path) -> Candidate:
        before = path.stat()
        item = cls(path, signature(before), quick_fingerprint(path, before), sha256_of_file(path))
        item.validate()
        return item

    @property
    def index(self) -> tuple:
        return (normalize_path_key(self.path), *self.stamp[2:], self.fp, self.digest, "cex")

    def validate(self) -> None:
        st = self.path.stat()
        if signature(st) != self.stamp or quick_fingerprint(self.path, st) != self.fp:
            raise CexError(_CHANGED)


_api: LandCex | None = None


def _lower_priority() -> None:
    if os.name == "nt":
        # BELOW_NORMAL_PRIORITY_CLASS, including foreground batches so the UI stays responsive.
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)


def _extract(candidate: Candidate, directory: Path, dll: Path) -> tuple[dict, bytes | None]:
    from .cex_viewer import pack_first_view

    global _api
    if _api is None or _api.path != dll:
        _api = LandCex(dll)
    work = directory / f"{uuid4().hex}.cex"
    try:
        candidate.validate()
        copy_snapshot(candidate.path, work, candidate.path.stat(), candidate.digest)
        file = _api.open(work)
        try:
            data = extract_cex_tier1(file)
            display = pack_first_view(file)
        finally:
            file.close()
        candidate.validate()
        return data, display
    finally:
        work.unlink(missing_ok=True)


class CexPool:
    """A single pool shared by foreground batches and a bounded background producer."""

    def __init__(self, directory: Path):
        self.directory = directory
        self.workers = worker_count()
        self.background = min(self.workers, 4, max(2, (os.cpu_count() or 4) // 3))
        self._lock = threading.RLock()
        self._executor: ProcessPoolExecutor | None = None
        self._idle: threading.Timer | None = None
        self._pending: dict[tuple, Future] = {}
        self._closed = False
        self._active = 0
        self.available = threading.Event()
        self.available.set()

    @contextmanager
    def foreground(self):
        with self._lock:
            self._active += 1
            self.available.clear()
        try:
            yield
        finally:
            with self._lock:
                self._active -= 1
                if not self._active:
                    self.available.set()

    def submit_batch(self, items: list[Candidate], dll: Path) -> dict[str, Future]:
        """Accept size-ordered inputs. Balance large batches, keeping each lane smallest first.

        LoadData cost tracks file size. A single FIFO leaves the last worker reading
        the largest file after others go idle. Distribute the weight across lanes,
        then merge their ascending queues by expected start time. Small batches
        use the original ascending order directly.
        """
        if len(items) > self.workers:
            lanes: list[list[Candidate]] = [[] for _ in range(self.workers)]
            sizes = [0] * self.workers
            for item in reversed(items):
                k = sizes.index(min(sizes))
                lanes[k].append(item)
                sizes[k] += item.stamp[2]
            schedule = []
            for lane in lanes:
                start = 0
                for item in reversed(lane):
                    schedule.append((start, item))
                    start += item.stamp[2]
            items = [item for _, item in sorted(schedule, key=lambda pair: (pair[0], pair[1].stamp[2]))]
        return {item.digest: self.submit(item, dll) for item in items}

    def submit(self, item: Candidate, dll: Path) -> Future:
        key = (dll, item.digest)
        with self._lock:
            if self._closed:
                raise RuntimeError("解析池已关闭")
            if key in self._pending:
                return self._pending[key]
            if self._idle:
                self._idle.cancel()
                self._idle = None
            if self._executor is None:
                self.directory.mkdir(parents=True, exist_ok=True)
                self._executor = ProcessPoolExecutor(
                    max_workers=self.workers, mp_context=multiprocessing.get_context("spawn"),
                    initializer=_lower_priority,
                )
            try:
                future = self._executor.submit(_extract, item, self.directory, dll)
            except (BrokenProcessPool, OSError, RuntimeError):
                self._executor.shutdown(wait=False, cancel_futures=True)
                self._executor = None
                raise
            self._pending[key] = future
            future.add_done_callback(lambda _: self._done(key))
            return future

    def reset_broken(self) -> None:
        # BrokenProcessPool invalidates all outstanding futures, including healthy files.
        with self._lock:
            executor, self._executor = self._executor, None
        if executor:
            executor.shutdown(wait=True, cancel_futures=True)

    def _done(self, key: tuple) -> None:
        with self._lock:
            self._pending.pop(key, None)
            if not self._pending and not self._closed:
                self._idle = threading.Timer(_IDLE_SECONDS, self._expire)
                self._idle.daemon = True
                self._idle.start()

    def _expire(self) -> None:
        with self._lock:
            if self._idle is not threading.current_thread() or self._pending:
                return
            executor, self._executor = self._executor, None
            self._idle = None
        if executor:
            executor.shutdown(wait=True)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            if self._idle:
                self._idle.cancel()
            executor, self._executor = self._executor, None
        if executor:
            executor.shutdown(wait=True, cancel_futures=True)
