"""Exercise ZIP export and run the server suite from a pristine unpacked folder."""
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


spec = importlib.util.spec_from_file_location("bundle", Path(__file__).with_name("bundle-preview.py"))
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)


def test():
    with tempfile.TemporaryDirectory(prefix="pandora-server-check-") as tmp:
        base = Path(tmp).resolve()
        client = base / "client"
        root = client / bundle.SERVER
        for name in bundle.SOURCES:
            original = bundle.regular(bundle.ROOT / bundle.SERVER / name)
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, root / name)
        # Only generated placeholders. Verify allow-list packaging rather than
        # relying on a .gitignore, suffix, or a previous directory layout.
        for name in (".env", "data/vault.sqlite3", "tls/private.pem", "test/other.mjs", "copies/synthetic.pdv"):
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text("synthetic, not for delivery", encoding="ascii")
        path = bundle.package_server(client, True)
        check = bundle.package_server(client, False)
        bundle.require(path == check, "Unexpected ZIP location")
        before = path.read_bytes()
        (root / "README.md").write_text("new version", encoding="ascii")
        for write in (True, False):
            try:
                bundle.package_server(client, write)
            except ValueError as e:
                if "Different content" not in str(e):
                    raise
            else:
                raise AssertionError("Silent package overwrite")
        bundle.require(path.read_bytes() == before, "Previous release changed")
        with zipfile.ZipFile(path) as z:
            names = [bundle.SERVER + "/" + x for x in bundle.SOURCES]
            bundle.require(sorted(z.namelist()) == sorted(names) and len(names) == 6, "Unexpected ZIP members")
            bundle.require(all(b"synthetic, not for delivery" not in z.read(k) for k in names), "Unexpected placeholder")
            z.extractall(base / "unpacked", members=names)
        deployed = base / "unpacked" / bundle.SERVER
        subprocess.run(["node", "--test"], cwd=deployed, check=True, timeout=180)
        print("PASS: ZIP allow-list, no overwrite, verified server tests after extraction.")


if __name__ == "__main__":
    test()
