"""Verify the preview APKs without installing them. Python 3.10+, Android build-tools, JDK."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SDK = Path(os.environ["ANDROID_HOME"]).resolve()
OUT = ROOT / "android/app/build/outputs/apk"
APP = OUT / "debug/app-debug.apk"
TEST = OUT / "androidTest/debug/app-debug-androidTest.apk"
IDENTITY = "com.pandora.passwords.preview"
MAIN_IDENTITY = "com.pandora.passwords"
HISTORICAL_SHA256 = "885e07670fbab23e682936bc20e649e5250f90f869b577bc612f368b7a7ddb2d"
HISTORICAL_CERT = "e35442840de5abb5b09ab2bf4ca2cc837a3a45ce9ca911bfa3852cc3229cf51a"
ANDROID_RELEASE = json.loads((ROOT / "android/version.json").read_text(encoding="utf-8"))
VERSION, VERSION_CODE = ANDROID_RELEASE["versionName"], ANDROID_RELEASE["versionCode"]
JAVA = Path(os.environ["JAVA_HOME"]) / "bin" / ("java.exe" if os.name == "nt" else "java")


def require(ok, description):
    if not ok:
        raise ValueError(description)


def output(*command):
    p = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                       text=True, encoding="utf-8", errors="replace", timeout=120, check=False)
    require(p.returncode == 0, Path(command[0]).name + " rejected the artifact")
    return p.stdout


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for data in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(data)
    return digest.hexdigest()


def verify(file, tools, is_test=False, release=False, prepared=False):
    expected = MAIN_IDENTITY if release else IDENTITY + (".test" if is_test else "")
    release_dir = ROOT / "release/update" / VERSION
    require(file.resolve() == file and not file.is_symlink() and file.is_file(), "Expected a local APK file")
    if prepared:
        require(file == OUT / "release/app-release-unsigned.apk", "Invalid unsigned release location")
    elif release:
        require(file == release_dir / ("Pandora-Android-" + VERSION + ".apk"), "Invalid signed release location")
    else:
        require(file.is_relative_to(OUT.resolve()), "Unexpected output location")
    aapt = tools / ("aapt.exe" if os.name == "nt" else "aapt")
    badging = output(aapt, "dump", "badging", file)
    require("package: name='" + expected + "'" in badging, "Wrong application ID")
    require("sdkVersion:'23'" in badging and "targetSdkVersion:'35'" in badging, "Wrong API level")
    if not is_test:
        suffix = "" if release else "-preview"
        require("versionName='" + VERSION + suffix + "'" in badging and
                "versionCode='" + str(VERSION_CODE) + "'" in badging, "Wrong Android version")
        require("application-label:'Pandora" + ("" if release else " Preview") + "'" in badging, "Wrong application label")
        require("application-debuggable" not in badging, "Debugger must be disabled")
        require("launchable-activity: name='com.pandora.passwords.MainActivity'" in badging, "Missing entry point")
        manifest = output(aapt, "dump", "xmltree", file, "AndroidManifest.xml")
        for key in ["allowBackup", "usesCleartextTraffic"]:
            require(re.search(r"android:" + key + r"\([^)]+\)=\(type 0x12\)0x0\b", manifest),
                    "Manifest must disable " + key)
    cert = verify_signing(file, tools, release) if not prepared else None
    with zipfile.ZipFile(file) as z:
        names = z.namelist()
        require(len(names) == len(set(names)) and z.testzip() is None, "APK ZIP integrity failure")
        require("classes.dex" in names and "AndroidManifest.xml" in names, "Missing Android code")
        require(not any(s.lower().endswith((".jks", ".keystore", ".pem", ".key", ".pdv", ".map")) or
                        s.rsplit("/", 1)[-1].lower() in {"keystore.properties", "signing.properties"} for s in names),
                "Unexpected sensitive file or source map")
        if prepared:
            require(not any(re.search(r"^META-INF/[^/]+\.(SF|RSA|DSA|EC)$", name, re.I) for name in names),
                    "Unexpected signer in the unsealed APK")
        if "META-INF/version-control-info.textproto" in names:
            vcs = z.read("META-INF/version-control-info.textproto")
            require(b":\\" not in vcs and b"/Users/" not in vcs and b"/home/" not in vcs, "Local path in VCS metadata")
        dex = [z.read(name) for name in names if re.fullmatch(r"classes[0-9]*\.dex", name)]
        fixture_types = [b"FixtureTls;", b"FixtureLoginActivity;", b"IsolatedPanels;", b"CrossDeviceTest;", b"PreviewFrames;", b"SystemFrameTest;"]
        fixture = "assets/pandora-1980b96.synthetic.json"
        if is_test:
            source = ROOT / "android/app/src/androidTest" / fixture
            require(fixture in names and json.loads(z.read(fixture)) == json.loads(source.read_bytes()),
                    "Missing or changed encrypted original-format fixture")
            require(all(any(marker in file for file in dex) for marker in fixture_types), "Missing instrumentation companion")
        else:
            require(not any(name.endswith("pandora-1980b96.synthetic.json") for name in names), "Test data in production")
            require(not any(marker in file for file in dex for marker in fixture_types + [
                b"preview-original-release", b"pandora-1980b96.synthetic", b"Synthetic only",
                b"pandoraCert", b"pandoraIsolated", b"pandoraVisual", b"pandoraCheckBars", b"pandoraNavigationContrast", b"pandoraFrame", b"pandoraIconPort", b"Pandora QA loopback", b"10.0.2.2", b"Fiction Only",
            ]), "A test-only trust configuration or driver reached the app")
            config = json.loads(z.read("assets/capacitor.config.json"))
            android = config["android"]
            server = config["server"]
            require(config["loggingBehavior"] == "none" and android["webContentsDebuggingEnabled"] is False and
                    android["allowMixedContent"] is False and android["minWebViewVersion"] >= 102,
                    "WebView security settings changed")
            require(server["hostname"] == "localhost" and server["androidScheme"] == "https" and
                    server["cleartext"] is False and "url" not in server and "allowNavigation" not in server and
                    server["errorPath"] == "compatibility.html", "Unexpected WebView origin or compatibility page")
            require(config["plugins"]["CapacitorHttp"]["enabled"] is False, "Unexpected global HTTP override")
        if not is_test:
            dist = ROOT / "dist"
            require((dist / "index.html").is_file(), "Build the web distribution first")
            expected_files = {p.relative_to(dist).as_posix(): p for p in dist.rglob("*") if p.is_file()}
            shipped = {n[len("assets/public/"):] for n in names if n.startswith("assets/public/") and not n.endswith("/")}
            require(shipped - {"cordova.js", "cordova_plugins.js"} == set(expected_files), "Stale web assets")
            for name, source in expected_files.items():
                require(z.read("assets/public/" + name) == source.read_bytes(), "Web byte mismatch: " + name)
            require(not any(s.endswith("/splash.png") for s in names), "Unexpected template splash")
            verify_branding(file, tools)
    print("PASS", expected, file.stat().st_size, "bytes", sha256(file),
          "(unsigned intermediate only)" if prepared else "")
    return cert


def verify_branding(file, tools):
    """Inspect the Android resource table actually packaged, including the shrinker's substitutions."""
    aapt = tools / ("aapt2.exe" if os.name == "nt" else "aapt2")
    table = output(aapt, "dump", "resources", file)
    # Parse one labelled resource at a time, not an arbitrary matching filename.
    headings = list(re.finditer(r"(?m)^\s*resource (0x[\da-f]+) ([\w/.-]+)\s*$", table))
    blocks = {m.group(2): (m.group(1), table[m.end():headings[i + 1].start() if i + 1 < len(headings) else None])
              for i, m in enumerate(headings)}

    def tree(resource, qualifier):
        require(resource in blocks, "Missing native resource " + resource)
        x = re.search(r"(?m)^\s*\(" + re.escape(qualifier) + r"\) \(file\) (res/[^ ]+) type=XML$",
                      blocks[resource][1])
        require(x, "Missing " + resource + "/" + qualifier)
        return output(aapt, "dump", "xmltree", file, "--file", x.group(1))

    paths = re.findall(r'<path fill="#fff" d="([^"]+)"', (ROOT / "public/pandora-mark.svg").read_text(encoding="utf-8"))
    require(len(paths) == 4, "Unexpected Pandora canonical artwork")
    for vector in ("drawable/ic_launcher_foreground", "drawable/ic_launcher_monochrome", "drawable/pandora_splash_mark"):
        x = tree(vector, "")
        for d in paths:
            require(d in x, "Native vector is not the original mark: " + vector)
    for mip in ("mipmap/ic_launcher", "mipmap/ic_launcher_round"):
        vector = tree(mip, "anydpi")
        require(all(d in vector for d in paths), "Legacy launcher is not the original mark")
        for api in (26, 33):
            adaptive = tree(mip, "anydpi-v" + str(api))
            require("E: adaptive-icon" in adaptive and "E: foreground" in adaptive and "E: background" in adaptive,
                    "Unexpected adaptive icon structure")
            lines = adaptive.splitlines()
            refs = {}
            for i, line in enumerate(lines[:-1]):
                m = re.search(r"E: (foreground|background|monochrome)", line)
                if m:
                    refs[m.group(1)] = lines[i + 1]
            require("@" + blocks["drawable/ic_launcher_foreground"][0] in refs.get("foreground", ""),
                    "Adaptive foreground does not use original logo")
            require("@" + blocks["color/ic_launcher_background"][0] in refs.get("background", ""),
                    "Adaptive background does not use Pandora palette")
            require((api == 33 and "@" + blocks["drawable/ic_launcher_monochrome"][0] in refs.get("monochrome", "")) or
                    (api == 26 and "monochrome" not in refs), "Wrong themed icon API resource")
    require("#ff0c0c0d" in blocks["color/ic_launcher_background"][1].lower(), "Wrong brand contrast")
    start = blocks["style/AppTheme.NoActionBarLaunch"][1]
    require("=@drawable/pandora_splash_mark" in start and "=@color/ic_launcher_background" in start,
            "Native launch theme must resolve the dedicated splash mark and background")
    print("PASS exact native Pandora branding: 23–25 vector, 26+ adaptive, 33+ monochrome, round, splash.")


def verify_signing(file, tools, release, *, check_warnings=True):
    check = output(JAVA, "-XX:+PerfDisableSharedMem", "-jar", tools / "lib/apksigner.jar",
                   "verify", "--verbose", "--print-certs", file)
    for scheme in ["v1", "v2", "v3"] if release else ["v1", "v2"]:
        require(re.search(r"Verified using " + scheme + r" scheme [^\n]+: true", check), "Missing " + scheme)
    require("Number of signers: 1" in check, "Unexpected signer count")
    cert = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", check)
    require(cert, "Missing certificate fingerprint")
    if release:
        require(cert.group(1) == HISTORICAL_CERT and "Signer #1 key size (bits): 4096" in check,
                "Release signer does not match Pandora v0.2.0")
    warnings = [line.strip() for line in check.splitlines() if line.startswith("WARNING:")]
    if check_warnings:
        # v1 (API 23) does not cover standard META-INF markers. Newer schemes cover these bytes.
        require(all(re.match(r"WARNING: META-INF/(?:com/android/build/gradle/app-metadata\.properties|"
                             r"version-control-info\.textproto|[\w.\-]+\.version|services/kotlinx\.coroutines\.[\w.]+) not protected by signature\.", w)
                    for w in warnings), "Unexpected APK signing warning")
    if warnings:
        print("NOTE:", len(warnings), "v1 META-INF metadata warnings (API 23); v2 covers the APK from API 24.")
    return cert.group(1)


def verify_reference(reference, tools, current=None):
    require(reference.resolve() == reference and reference.is_file() and not reference.is_symlink(),
            "Historical reference must be a regular local file")
    require(sha256(reference) == HISTORICAL_SHA256, "The reference APK does not match SHA-256 on GitHub Releases")
    aapt = tools / ("aapt.exe" if os.name == "nt" else "aapt")
    historical_badging = output(aapt, "dump", "badging", reference)
    require("package: name='" + MAIN_IDENTITY + "' versionCode='15' versionName='0.2.0'" in historical_badging,
            "Unexpected historical identity")
    cert = verify_signing(reference, tools, True, check_warnings=False)
    if current:
        x = re.search(r"package: name='com\.pandora\.passwords' versionCode='([0-9]+)'",
                      output(aapt, "dump", "badging", current))
        require(x and int(x.group(1)) == VERSION_CODE and VERSION_CODE >= 111,
                "Release code must advance past 1.1.0 (110)")
        verify(current, tools, release=True)
        output(tools / ("zipalign.exe" if os.name == "nt" else "zipalign"), "-c", "4", current)
    print("PASS historical package/signature:", MAIN_IDENTITY, "versionCode=15, SHA-256=" + cert)


def export():
    release = ROOT / "release/preview"
    release.mkdir(parents=True, exist_ok=True)
    require(release.resolve() == release, "Unexpected release path")
    target = release / ("Pandora-Preview-" + VERSION + ".apk")
    if target.exists():
        require(target.resolve() == target and sha256(APP) == sha256(target),
                "A different testing APK is already present. Preserve it before exporting.")
    else:
        with tempfile.NamedTemporaryFile(dir=release, suffix=".tmp", delete=False) as fd:
            tmp = Path(fd.name)
        try:
            shutil.copyfile(APP, tmp)
            require(sha256(APP) == sha256(tmp), "Export mismatch")
            os.link(tmp, target)
        finally:
            tmp.unlink(missing_ok=True)
    print("Exported:", target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tools", default="34.0.0")
    parser.add_argument("--export", action="store_true")
    parser.add_argument("--historical", type=Path)
    parser.add_argument("--verify-update", action="store_true")
    parser.add_argument("--check-prepared", action="store_true")
    args = parser.parse_args()
    require(re.fullmatch(r"\d+\.\d+\.\d+", args.tools), "Invalid build tool version")
    tools = SDK / "build-tools" / args.tools
    if args.historical is not None:
        require(not args.export and not (args.verify_update and args.check_prepared), "Conflicting modes")
        current = ROOT / "release/update" / VERSION / ("Pandora-Android-" + VERSION + ".apk") if args.verify_update else None
        verify_reference(args.historical, tools, current)
        if args.check_prepared:
            verify(OUT / "release/app-release-unsigned.apk", tools, release=True, prepared=True)
    else:
        require(not args.check_prepared and not args.verify_update, "Set --historical to the verified v0.2.0 APK")
        require(verify(APP, tools) == verify(TEST, tools, True), "APK signer mismatch")
        if args.export:
            export()
