"""Check Gradle JUnit XML from the isolated preview build, not a device or live vault."""
from pathlib import Path
import argparse
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "android/app/build"
UNIT = {
    "NativeChecksTest": {"autofillFields", "atomicStorage", "privateSiteIcons", "boundedSync"},
    "VerifiedExportTest": {"exactUtf8IncludingMultipleBlocks", "missingOrDifferentBytesNeverReportSuccess"},
}
AVD = {
    "IdentityTest": {
        "identityAndProtectedSystemService", "launchAndKeystorePinRoundTrip", "clipboardExpiryClearsTheOwnedValue",
        "nativeDatasetBindsAnInstalledSigningIdentity", "zVaultSurvivesRecreationAndFourDigitPin", "clipboardExpiryHonorsNewOwner",
    },
}


def check(directory, required):
    expected = {("com.pandora.passwords." + cls, name) for cls, methods in required.items() for name in methods}
    found = set()
    for path in directory.rglob("TEST-*.xml"):
        data = ET.parse(path)
        for node in data.iter():
            if node.tag in {"error", "failure", "skipped"}:
                raise ValueError("Android test skipped or failed")
            if node.tag == "testcase":
                identity = (node.get("classname"), node.get("name"))
                if identity in found:
                    raise ValueError("Android test repeated instead of one isolated run")
                found.add(identity)
    if not expected <= found:
        raise ValueError("Required Android tests missing: " + ", ".join(sorted(name for _, name in expected - found)))
    print("PASS:", len(found), "Android tests, none skipped.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--avd", action="store_true", help="Also require the isolated IdentityTest class on an API 35 AVD")
    args = parser.parse_args()
    check(BUILD / "test-results/testDebugUnitTest", UNIT)
    if args.avd:
        check(BUILD / "outputs/androidTest-results/connected/debug", AVD)
