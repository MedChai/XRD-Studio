"""Read a candidate tree without writing to its source files or the database."""

from __future__ import annotations

import hashlib
import os
import stat
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event

from .classify import CHI_SUFFIXES, HEAD_BYTES, classify_head

SETTLE_SECONDS = 0.25
CHUNK_BYTES = 4 * 1024 * 1024
CANDIDATE_BATCH = 2048


class ScanCancelled(Exception):
    pass


class FolderUnavailable(Exception):
    pass


def path_key(path: str) -> str:
    return os.path.normcase(path).replace(os.sep, "/")


def is_reparse(info: os.stat_result) -> bool:
    return bool(getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _signature(info: os.stat_result) -> tuple:
    # Windows fstat and lstat may report different ctime values for the same file.
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


@dataclass(frozen=True)
class FileVersion:
    path: str
    kind: str
    size: int
    mtime_ns: int
    digest: str


@dataclass(frozen=True)
class Gap:
    path: str
    subtree: bool


@dataclass
class Observation:
    directories: dict[str, str] = field(default_factory=dict)
    files: dict[str, FileVersion] = field(default_factory=dict)
    gaps: dict[str, Gap] = field(default_factory=dict)
    reclassified: set[str] = field(default_factory=set)


@dataclass(frozen=True)
class Candidate:
    path: Path
    relative: str
    key: str
    info: os.stat_result
    ready_at: float


@dataclass
class ScanProgress:
    cancel: Event
    report: Callable[[int, int], None]
    checked: int = 0
    bytes_read: int = 0
    _next_report: float = 0.0

    def check(self, delay: float = 0) -> None:
        if self.cancel.wait(delay):
            raise ScanCancelled

    def publish(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if force or now >= self._next_report:
            self.report(self.checked, self.bytes_read)
            self._next_report = now + 0.1

    def read(self, byte_count: int) -> None:
        self.bytes_read += byte_count
        self.publish()

    def file_done(self) -> None:
        self.checked += 1
        if self.checked % 128 == 0:
            self.check(0.001)
        self.publish()


def _root_stat(root: Path) -> os.stat_result:
    try:
        info = root.lstat()
        if root == Path(root.anchor) or not stat.S_ISDIR(info.st_mode) or is_reparse(info):
            raise FolderUnavailable
        return info
    except OSError as exc:
        raise FolderUnavailable from exc


def verify_root(root: Path, before: os.stat_result) -> None:
    after = _root_stat(root)
    if (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino):
        raise FolderUnavailable


def scan_tree(root: Path, known: dict[str, FileVersion], progress: ScanProgress
              ) -> tuple[Observation, os.stat_result]:
    initial_root = _root_stat(root)
    result = Observation()
    candidates: list[Candidate] = []
    remaining = [(root, "")]
    while remaining:
        progress.check()
        directory, relative = remaining.pop()
        try:
            info = directory.lstat()
            if not stat.S_ISDIR(info.st_mode) or is_reparse(info):
                raise OSError("Directory was replaced during the scan")
            with os.scandir(directory) as listing:
                for entry in listing:
                    progress.check()
                    child = f"{relative}/{entry.name}" if relative else entry.name
                    key = path_key(child)
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if not entry.name.startswith(".") and not is_reparse(
                                entry.stat(follow_symlinks=False)
                            ):
                                result.directories[key] = child
                                remaining.append((Path(entry.path), child))
                            continue
                        if not entry.is_file(follow_symlinks=False):
                            continue
                        suffix = Path(entry.name).suffix.lower()
                        if suffix != ".cex" and suffix not in CHI_SUFFIXES:
                            progress.file_done()
                            continue
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        result.gaps[key] = Gap(child, True)
                        continue
                    if is_reparse(info):
                        continue
                    old = known.get(key)
                    if old and (old.size, old.mtime_ns) == (info.st_size, info.st_mtime_ns):
                        result.files[key] = FileVersion(child, old.kind, old.size, old.mtime_ns, old.digest)
                        progress.file_done()
                    else:
                        path = Path(entry.path)
                        try:
                            # DirEntry.stat() omits inode/device on Windows. Use lstat
                            # for the first observation of a version we will read.
                            first = path.lstat()
                            if not stat.S_ISREG(first.st_mode) or is_reparse(first):
                                raise OSError("File was replaced during discovery")
                            candidates.append(Candidate(path, child, key, first, time.monotonic() + SETTLE_SECONDS))
                        except OSError:
                            result.gaps[key] = Gap(child, False)
                            progress.file_done()
                        if len(candidates) == CANDIDATE_BATCH:
                            _read_batch(candidates, known, result, progress)
        except OSError as exc:
            if not relative:
                raise FolderUnavailable from exc
            result.gaps[path_key(relative)] = Gap(relative, True)

    _read_batch(candidates, known, result, progress)
    progress.publish(force=True)
    verify_root(root, initial_root)
    return result, initial_root


def _read_batch(candidates: list[Candidate], known: dict[str, FileVersion], result: Observation,
                progress: ScanProgress) -> None:
    for candidate in candidates:
        try:
            version = _read_candidate(candidate, progress)
            if version is not None:
                result.files[candidate.key] = version
            elif candidate.key in known:
                result.reclassified.add(candidate.key)
        except OSError:
            result.gaps[candidate.key] = Gap(candidate.relative, False)
        progress.file_done()
    candidates.clear()


def _read_candidate(candidate: Candidate, progress: ScanProgress) -> FileVersion | None:
    progress.check(max(0, candidate.ready_at - time.monotonic()))
    path = candidate.path
    before = path.lstat()
    expected = _signature(candidate.info)
    if not stat.S_ISREG(before.st_mode) or is_reparse(before) or _signature(before) != expected:
        raise OSError("File changed while waiting for it to settle")

    with path.open("rb") as source:
        if _signature(os.fstat(source.fileno())) != expected:
            raise OSError("File changed before reading")
        kind = "cex"
        digest = hashlib.sha256()
        if path.suffix.lower() in CHI_SUFFIXES:
            head = source.read(HEAD_BYTES)
            progress.read(len(head))
            kind = classify_head(head)["kind"]
            digest.update(head)
        if kind in ("cex", "CV", "EIS"):
            while block := source.read(CHUNK_BYTES):
                progress.read(len(block))
                digest.update(block)
                progress.check(0.001 if len(block) == CHUNK_BYTES else 0)
        if _signature(os.fstat(source.fileno())) != expected:
            raise OSError("File changed while reading")

    if _signature(path.lstat()) != expected:
        raise OSError("File was replaced while reading")
    if kind in ("cex", "CV", "EIS"):
        return FileVersion(candidate.relative, kind, before.st_size, before.st_mtime_ns, digest.hexdigest())
    return None
