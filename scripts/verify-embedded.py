#!/usr/bin/env python3
"""Verify the actual portable payload against the separately checked unpacked folder on Windows."""
from __future__ import annotations

import argparse
import hashlib
import json
import mmap
import os
import re
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "release/build-cache/packager/7zip@1.0.0"
# Pinned Windows x64 file extracted from app-builder-lib's 7zip-win-x64.tar.gz
# SHA-256 be071f15bd6da2f78fe81c6ddef2009b0c4d8a51f36b780cb806c7e6df95e1b3.
BINARY = "223b873c50380fe9a39f1a22b6abf8d46db506e1c08d08312902f6f3cd1f7ac3"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read_file(path):
    require(path.is_file() and path.resolve() == path, "Missing or redirected build output")
    return path


def digest(path):
    result = hashlib.sha256()
    with read_file(path).open("rb") as f:
        while data := f.read(1 << 20):
            result.update(data)
    return result.hexdigest()


def compressed_body(source, target):
    # An NSIS portable contains both a prefix and a trailing launcher block.
    # Locate its exact 7z extent. Do not treat the whole outer executable as
    # a 7z file or discard a 'trailing bytes' warning during integrity checks.
    with read_file(source).open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as blob:
        require(blob[:2] == b"MZ" and len(blob) < 512 << 20, "Unexpected portable")
        pos = blob.find(bytes.fromhex("377abcaf271c"))
        require(0 < pos < 8 << 20, "Missing embedded 7z header")
        crc, offset, size, end_crc = struct.unpack_from("<IQQI", blob, pos + 8)
        require(zlib.crc32(blob[pos+12:pos+32]) == crc, "Invalid start header CRC")
        start = pos + 32 + offset
        end = start + size
        require(0 < size <= 4 << 20 and start < end <= len(blob), "Invalid payload extent")
        require(zlib.crc32(blob[start:end]) == end_crc, "Invalid end header CRC")
        for i in range(pos, end, 1 << 20):
            target.write(blob[i:min(i + (1 << 20), end)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--setup", action="store_true", help="Verify the actual NSIS setup instead of Preview portable")
    setup = parser.parse_args().setup
    out = ROOT / ("release/update" if setup else "release/preview")
    require(os.name == "nt", "Windows x64 only")
    candidates = list(CACHE.glob("7zip-win-x64-*/bin/7za.exe"))
    require(len(candidates) == 1 and digest(candidates[0]) == BINARY, "Unverified packager binary")
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    require(isinstance(version, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}", version), "Invalid stable package version")
    exe = out / (("Pandora-Setup-" if setup else "Pandora-Preview-") + version + ".exe")
    unpacked = out / "win-unpacked"
    require(unpacked.is_dir() and unpacked.resolve() == unpacked, "Unexpected unpacked directory")
    with tempfile.TemporaryDirectory(prefix="pandora-sfx-") as temp:
        archive = Path(temp) / "payload.7z"
        with archive.open("xb") as target:
            compressed_body(exe, target)
        binary = str(candidates[0])

        def run(*args):
            return subprocess.run([binary, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, check=True, timeout=100,
                                  creationflags=subprocess.CREATE_NO_WINDOW).stdout

        listing = run("l", "-slt", "-sccUTF-8", "-ba", str(archive)).decode("utf-8")
        entries = {}
        for block in listing.replace("\r", "").strip().split("\n\n"):
            values = dict(line.split(" = ", 1) for line in block.splitlines() if " = " in line)
            if values.get("Attributes", "").startswith("D"):
                continue
            name = values["Path"].replace("\\", "/")
            require(name not in entries and all(x not in ("", ".", "..") for x in name.split("/"))
                    and ":" not in name, "Unexpected portable entry")
            entries[name] = (int(values["Size"]), values["CRC"])
        expected = {p.relative_to(unpacked).as_posix(): read_file(p) for p in unpacked.rglob("*") if p.is_file()}
        require(entries.keys() == expected.keys(), "Portable and unpacked file sets differ")
        for name, path in expected.items():
            size, checksum = entries[name]
            require(path.stat().st_size == size, "Portable size mismatch")
            crc = 0
            with path.open("rb") as f:
                while data := f.read(1 << 20):
                    crc = zlib.crc32(data, crc)
            require(checksum == f"{crc:08X}" or (size == 0 and not checksum), "Portable CRC mismatch")
        run("t", "-mmt=1", "-bd", str(archive))
        for rel in (("Pandora.exe" if setup else "Pandora-Preview.exe"), "resources/app.asar"):
            hashed = hashlib.sha256()
            command = [binary, "x", "-so", "-mmt=1", "-bd", str(archive), rel.replace("/", "\\")]
            with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW) as child:
                while chunk := child.stdout.read(1 << 20):
                    hashed.update(chunk)
                require(child.wait(timeout=100) == 0, "Could not read embedded bytes")
            fingerprint = hashed.hexdigest()
            require(fingerprint == digest(expected[rel]), "Embedded executable or ASAR differs")
            print(f"PASS embedded {rel}: {fingerprint}")
        print(f"PASS NSIS embedded 7z: {len(entries)} files, full decompression, size and CRC match.")


if __name__ == "__main__":
    main()
