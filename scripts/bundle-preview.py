"""Seal already-verified test artifacts. No third-party packages, no network.

This only checks identity, contents and checksums. Run the native launch and
signature checks first. No signing material or personal data belongs in a ZIP.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
SERVER = "pandora-local-server"
SOURCES = ("README.md", "package.json", "server.mjs", "http.mjs", "store.mjs", "test/server.test.mjs")
CHECKSUMS = "SHA256SUMS.txt"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def regular(path):
    require(path.resolve(strict=True) == path and not path.is_symlink() and path.is_file(),
            "Expected a regular file: " + path.name)
    return path


def folder(path, create=False):
    if create:
        path.mkdir(exist_ok=True)
    require(path.resolve(strict=True) == path and not path.is_symlink() and path.is_dir(),
            "Unexpected release directory")
    return path


def version(root, name):
    spec = json.loads(regular(root / "package.json").read_text(encoding="utf-8"))
    require(spec.get("name") == name and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", spec.get("version", "")),
            "Unexpected package identity")
    return spec["version"]


def digest(file):
    h = hashlib.sha256()
    with regular(file).open("rb") as reader:
        for part in iter(lambda: reader.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()


def publish(target, data, write):
    """Never clobber a previous ZIP/checksum. Publish verified bytes atomically."""
    if write and not target.exists():
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False, prefix=".preview-") as f:
                tmp = Path(f.name)
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            require(regular(tmp).read_bytes() == data, "Incomplete temporary file")
            os.link(tmp, target)  # exclusive, same filesystem (NTFS or POSIX)
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)
    require(regular(target).stat().st_size == len(data) and target.read_bytes() == data,
            "Different content: " + target.name + ". Preserve the older build first.")


def manifest(release, files, write):
    lines = "".join(digest(file) + "  " + file.name + "\n" for file in files)
    publish(release / CHECKSUMS, lines.encode("ascii"), write)
    print(lines, end="")


def package_server(app, write):
    root = folder(app / SERVER)
    ver = version(root, SERVER)
    files = {}
    # Explicit, non-recursive set. Never walk a directory with a live data store.
    for name in SOURCES:
        source = regular(root / name)
        require(0 < source.stat().st_size <= 1024 * 1024, "Unexpected server source size")
        files[SERVER + "/" + name] = source.read_bytes()
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, body in files.items():
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, body, compress_type=zipfile.ZIP_STORED)
    release = folder(root / "release", create=write)
    target = release / ("Pandora-Local-Server-" + ver + ".zip")
    publish(target, data.getvalue(), write)
    with zipfile.ZipFile(target) as archive:
        require(archive.namelist() == list(files) and archive.testzip() is None, "ZIP member or CRC error")
        require(all(archive.read(k) == v for k, v in files.items()), "ZIP differs from the server checkout")
    manifest(release, [target], write)
    return target


def clients(app, write):
    ver = version(app, "pandora")
    android_ver = json.loads(regular(app / "android/version.json").read_bytes())["versionName"]
    require(isinstance(android_ver, str) and re.fullmatch(r"\d+\.\d+\.\d+", android_ver), "Invalid Android version")
    release = folder(app / "release/preview")
    exe = regular(release / ("Pandora-Preview-" + ver + ".exe"))
    apk = regular(release / ("Pandora-Preview-" + android_ver + ".apk"))
    with exe.open("rb") as source:
        require(source.read(2) == b"MZ", "Missing executable header")
    with zipfile.ZipFile(apk) as archive:
        require("AndroidManifest.xml" in archive.namelist() and "classes.dex" in archive.namelist()
                and "assets/public/index.html" in archive.namelist() and archive.testzip() is None,
                "APK contents or CRC error")
    manifest(release, [exe, apk], write)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Create missing ZIPs/checksums. Default: verify without modifying.")
    parser.add_argument("--server-only", action="store_true", help="Skip Windows and Android artifacts")
    args = parser.parse_args()
    package_server(ROOT, args.write)
    if not args.server_only:
        clients(ROOT, args.write)
    print("PASS: byte comparison and checksums. Native signature and startup checks are separate.")


if __name__ == "__main__":
    main()
