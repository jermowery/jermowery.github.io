#!/usr/bin/env python3
"""Verify Play Store release AAB compliance for the Recipes TWA (dev.mowery.recipes)."""

from __future__ import annotations

import argparse
import os
import pathlib
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile

ANDROID_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_AAB_PATH = str(ANDROID_ROOT / "app/build/outputs/bundle/release/app-release.aab")
DEFAULT_MANIFEST_PATH = str(
    ANDROID_ROOT / "app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml"
)
ALLOWED_PERMISSIONS: set[str] = set()
FORBIDDEN_SUBSTRINGS = (
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.POST_NOTIFICATIONS",
    "READ_MEDIA_",
    "WRITE_EXTERNAL_STORAGE",
    "READ_EXTERNAL_STORAGE",
    "ACCESS_FINE_LOCATION",
    "CAMERA",
)


def check_aab(aab_path: str) -> tuple[bool, int]:
    if not os.path.isfile(aab_path):
        print(f"Error: Release AAB not found: {aab_path}", file=sys.stderr)
        sys.exit(1)

    has_proguard_map = False
    so_count = 0
    names: set[str] = set()

    with zipfile.ZipFile(aab_path) as zf:
        for name in zf.namelist():
            names.add(name)
            if name == "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map":
                has_proguard_map = True
            if name.endswith(".so"):
                so_count += 1
                data = zf.read(name)
                if data[:4] == b"\x7fELF" and data[4] == 2:
                    e_phoff = struct.unpack_from("<Q", data, 32)[0]
                    e_phentsize, e_phnum = struct.unpack_from("<HH", data, 54)
                    for i in range(e_phnum):
                        off = e_phoff + i * e_phentsize
                        if struct.unpack_from("<I", data, off)[0] == 1:
                            p_align = struct.unpack_from("<Q", data, off + 48)[0]
                            if p_align < 0x4000:
                                print(
                                    f"{name} PT_LOAD p_align {hex(p_align)} < 16 KB",
                                    file=sys.stderr,
                                )
                                sys.exit(1)

    if not has_proguard_map:
        print("Missing R8 proguard.map in AAB BUNDLE-METADATA", file=sys.stderr)
        sys.exit(1)

    for required_res in (
        "base/res/drawable/ic_launcher_background.xml",
        "base/res/drawable/ic_launcher_foreground.xml",
        "base/res/drawable/ic_launcher_monochrome.xml",
    ):
        if required_res not in names:
            print(f"Missing adaptive icon resource in AAB: {required_res}", file=sys.stderr)
            sys.exit(1)

    if not any(n.startswith("base/res/mipmap-anydpi") and n.endswith("/ic_launcher.xml") for n in names):
        print("Missing mipmap-anydpi ic_launcher.xml adaptive icon definition in AAB", file=sys.stderr)
        sys.exit(1)

    return has_proguard_map, so_count


def check_manifest(manifest_path: str) -> list[str]:
    if not os.path.isfile(manifest_path):
        print(f"Error: Merged release manifest not found: {manifest_path}", file=sys.stderr)
        sys.exit(1)

    raw_xml = pathlib.Path(manifest_path).read_text(encoding="utf-8")
    if 'android:pathPrefix="/cliploop"' in raw_xml or 'android:path="/cliploop"' in raw_xml:
        print("Merged manifest must not claim /cliploop paths (owned by dev.mowery.cliploop)", file=sys.stderr)
        sys.exit(1)

    root = ET.parse(manifest_path).getroot()
    ns = "{http://schemas.android.com/apk/res/android}"
    app = root.find("application")
    activities = {
        el.attrib.get(f"{ns}name", "")
        for el in (app.findall("activity") if app is not None else [])
    }
    services = {
        el.attrib.get(f"{ns}name", "")
        for el in (app.findall("service") if app is not None else [])
    }
    if "com.google.androidbrowserhelper.trusted.LauncherActivity" not in activities:
        print(
            "Merged manifest is missing com.google.androidbrowserhelper.trusted.LauncherActivity",
            file=sys.stderr,
        )
        sys.exit(1)
    if "com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity" not in activities:
        print(
            "Merged manifest is missing ManageDataLauncherActivity (required by LauncherActivity.launchTwa)",
            file=sys.stderr,
        )
        sys.exit(1)
    if "com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity" in activities:
        print(
            "Merged manifest must not declare unused NotificationPermissionRequestActivity",
            file=sys.stderr,
        )
        sys.exit(1)
    if "com.google.androidbrowserhelper.trusted.DelegationService" in services:
        print(
            "Merged manifest must not declare unused DelegationService",
            file=sys.stderr,
        )
        sys.exit(1)

    perms = [el.attrib.get(f"{ns}name", "") for el in root.findall("uses-permission")]
    for perm in perms:
        for forbidden in FORBIDDEN_SUBSTRINGS:
            if forbidden in perm:
                print(f"Forbidden permission in merged manifest: {perm}", file=sys.stderr)
                sys.exit(1)
        if perm not in ALLOWED_PERMISSIONS and not perm.endswith("DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"):
            print(f"Unexpected permission in merged manifest: {perm}", file=sys.stderr)
            sys.exit(1)
    return perms


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--aab", default=DEFAULT_AAB_PATH)
    parser.add_argument("--manifest", default=DEFAULT_MANIFEST_PATH)
    args = parser.parse_args()

    has_map, so_count = check_aab(args.aab)
    perms = check_manifest(args.manifest)
    print(
        f"TWA compliance passed: proguard_map={has_map}, native_so_count={so_count} (16KB clean), "
        f"uses-permissions={perms}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
