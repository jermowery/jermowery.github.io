#!/usr/bin/env python3
"""Verify Play Store release AAB compliance for the Recipes TWA (dev.mowery.recipes)."""

from __future__ import annotations

import argparse
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

ANDROID_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_AAB_PATH = str(ANDROID_ROOT / "app/build/outputs/bundle/release/app-release.aab")
DEFAULT_MANIFEST_PATH = str(
    ANDROID_ROOT / "app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml"
)
DEFAULT_SHORTCUTS_PATH = str(ANDROID_ROOT / "app/src/main/res/xml/shortcuts.xml")

ANDROID_NS = "{http://schemas.android.com/apk/res/android}"
LAUNCHER_ACTIVITY = "com.google.androidbrowserhelper.trusted.LauncherActivity"
SHORTCUT_TRAMPOLINE_ACTIVITY = "com.google.androidbrowserhelper.trusted.ShortcutTrampolineActivity"
MANAGE_DATA_ACTIVITY = "com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity"

REQUIRED_EXACT_PATHS = {"", "/", "/de", "/pt-br", "/recipes", "/tags", "/search", "/privacy"}
REQUIRED_PREFIXES = {"/de/", "/pt-br/", "/recipes/", "/tags/", "/search/", "/privacy/"}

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


def check_elf_alignment(name: str, data: bytes) -> None:
    if len(data) < 64 or data[:4] != b"\x7fELF":
        return
    elf_class = data[4]
    ei_data = data[5]
    if elf_class != 2:
        return
    endian = "<" if ei_data == 1 else ">" if ei_data == 2 else None
    if endian is None:
        print(f"Invalid ELF endianness in {name}: {ei_data}", file=sys.stderr)
        sys.exit(1)

    e_phoff = struct.unpack_from(f"{endian}Q", data, 32)[0]
    e_phentsize, e_phnum = struct.unpack_from(f"{endian}HH", data, 54)
    if e_phnum == 0:
        return
    if e_phentsize < 56:
        print(f"Invalid ELF64 e_phentsize ({e_phentsize}) in {name}", file=sys.stderr)
        sys.exit(1)
    table_end = e_phoff + e_phnum * e_phentsize
    if e_phoff > len(data) or table_end > len(data):
        print(
            f"Truncated ELF64 program header table in {name} (end={table_end}, size={len(data)})",
            file=sys.stderr,
        )
        sys.exit(1)

    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        if off + 56 > len(data):
            print(f"Truncated ELF64 program header {i} in {name}", file=sys.stderr)
            sys.exit(1)
        p_type = struct.unpack_from(f"{endian}I", data, off)[0]
        if p_type == 1:  # PT_LOAD
            p_align = struct.unpack_from(f"{endian}Q", data, off + 48)[0]
            if p_align < 0x4000:
                print(f"{name} PT_LOAD p_align {hex(p_align)} < 16 KB", file=sys.stderr)
                sys.exit(1)


def check_aab_signature(aab_path: str, names: set[str], require_signed: bool) -> bool:
    upper_names = {n.upper() for n in names}
    has_sf = any(n.startswith("META-INF/") and n.endswith(".SF") for n in upper_names)
    has_block = any(
        n.startswith("META-INF/") and n.endswith((".RSA", ".DSA", ".EC")) for n in upper_names
    )
    signed = has_sf and has_block

    if require_signed and not signed:
        print(
            f"AAB is unsigned (missing META-INF/*.SF and signature block): {aab_path}",
            file=sys.stderr,
        )
        sys.exit(1)

    if signed and shutil.which("jarsigner") is not None:
        result = subprocess.run(
            ["jarsigner", "-verify", aab_path],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            print(f"jarsigner verification failed for {aab_path}:\n{result.stdout}{result.stderr}", file=sys.stderr)
            sys.exit(1)

    return signed


def check_aab(aab_path: str, require_signed: bool) -> tuple[bool, int, bool]:
    if not os.path.isfile(aab_path):
        print(f"Error: Release AAB not found: {aab_path}", file=sys.stderr)
        sys.exit(1)

    has_proguard_map = False
    so_count = 0
    names: set[str] = set()

    try:
        with zipfile.ZipFile(aab_path) as zf:
            for name in zf.namelist():
                names.add(name)
                if name == "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map":
                    has_proguard_map = True
                if name.endswith(".so"):
                    so_count += 1
                    check_elf_alignment(name, zf.read(name))
    except zipfile.BadZipFile as exc:
        print(f"Invalid AAB archive ({aab_path}): {exc}", file=sys.stderr)
        sys.exit(1)

    is_signed = check_aab_signature(aab_path, names, require_signed=require_signed)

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

    return has_proguard_map, so_count, is_signed


def check_intent_filters(launcher: ET.Element) -> None:
    filters = launcher.findall("intent-filter")
    auto_verify_filters = [
        f for f in filters if f.attrib.get(f"{ANDROID_NS}autoVerify") == "true"
    ]
    if len(auto_verify_filters) != 1:
        print(
            f"Expected exactly 1 autoVerify App Links intent-filter on LauncherActivity, found {len(auto_verify_filters)}",
            file=sys.stderr,
        )
        sys.exit(1)

    app_filter = auto_verify_filters[0]
    actions = {el.attrib.get(f"{ANDROID_NS}name", "") for el in app_filter.findall("action")}
    categories = {el.attrib.get(f"{ANDROID_NS}name", "") for el in app_filter.findall("category")}
    if "android.intent.action.VIEW" not in actions:
        print("App Links intent-filter missing ACTION_VIEW", file=sys.stderr)
        sys.exit(1)
    if not {"android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"}.issubset(categories):
        print("App Links intent-filter missing DEFAULT/BROWSABLE category", file=sys.stderr)
        sys.exit(1)

    data_els = app_filter.findall("data")
    schemes = {el.attrib.get(f"{ANDROID_NS}scheme") for el in data_els if f"{ANDROID_NS}scheme" in el.attrib}
    hosts = {el.attrib.get(f"{ANDROID_NS}host") for el in data_els if f"{ANDROID_NS}host" in el.attrib}
    if schemes != {"https"} or hosts != {"mowery.dev"}:
        print(f"Unexpected App Links scheme/host: schemes={schemes}, hosts={hosts}", file=sys.stderr)
        sys.exit(1)

    paths = {el.attrib.get(f"{ANDROID_NS}path") for el in data_els if f"{ANDROID_NS}path" in el.attrib}
    prefixes = {
        el.attrib.get(f"{ANDROID_NS}pathPrefix") for el in data_els if f"{ANDROID_NS}pathPrefix" in el.attrib
    }
    patterns = {
        el.attrib.get(f"{ANDROID_NS}pathPattern") for el in data_els if f"{ANDROID_NS}pathPattern" in el.attrib
    }

    for spec in paths | prefixes | patterns:
        if spec is not None and "cliploop" in spec.lower():
            print(
                f"Merged manifest must not claim /cliploop paths (found {spec!r})",
                file=sys.stderr,
            )
            sys.exit(1)

    missing_paths = REQUIRED_EXACT_PATHS - paths
    if missing_paths:
        print(f"App Links filter missing required exact paths: {sorted(missing_paths)}", file=sys.stderr)
        sys.exit(1)

    missing_prefixes = REQUIRED_PREFIXES - prefixes
    if missing_prefixes:
        print(f"App Links filter missing required pathPrefixes: {sorted(missing_prefixes)}", file=sys.stderr)
        sys.exit(1)

    send_filters = [
        f
        for f in filters
        if any(a.attrib.get(f"{ANDROID_NS}name") == "android.intent.action.SEND" for a in f.findall("action"))
    ]
    if not send_filters:
        print("LauncherActivity missing ACTION_SEND intent-filter for Android Share Target", file=sys.stderr)
        sys.exit(1)
    has_text_plain = any(
        d.attrib.get(f"{ANDROID_NS}mimeType") == "text/plain"
        for f in send_filters
        for d in f.findall("data")
    )
    if not has_text_plain:
        print("ACTION_SEND intent-filter missing mimeType=text/plain", file=sys.stderr)
        sys.exit(1)


def check_launcher_metadata(launcher: ET.Element) -> None:
    meta = {
        el.attrib.get(f"{ANDROID_NS}name", ""): el
        for el in launcher.findall("meta-data")
    }
    # androidbrowserhelper:2.8.0 requires the upstream "androix" spelling for divider colors.
    for key in (
        "androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR",
        "androix.browser.trusted.NAVIGATION_BAR_DIVIDER_COLOR_DARK",
    ):
        if key not in meta:
            print(f"LauncherActivity missing required meta-data key: {key}", file=sys.stderr)
            sys.exit(1)

    for bad_key in (
        "android.support.customtabs.trusted.NAVIGATION_BAR_DIVIDER_COLOR",
        "android.support.customtabs.trusted.NAVIGATION_BAR_DIVIDER_COLOR_DARK",
    ):
        if bad_key in meta:
            print(f"LauncherActivity uses ignored divider meta-data key: {bad_key}", file=sys.stderr)
            sys.exit(1)

    launch_mode_el = meta.get("android.support.customtabs.trusted.LAUNCH_HANDLER_CLIENT_MODE")
    if launch_mode_el is None or launch_mode_el.attrib.get(f"{ANDROID_NS}value") != "navigate-existing":
        print(
            "LauncherActivity missing LAUNCH_HANDLER_CLIENT_MODE=navigate-existing",
            file=sys.stderr,
        )
        sys.exit(1)

    if "android.support.customtabs.trusted.METADATA_SHARE_TARGET" not in meta:
        print("LauncherActivity missing METADATA_SHARE_TARGET", file=sys.stderr)
        sys.exit(1)


def check_shortcuts(shortcuts_path: str) -> int:
    if not os.path.isfile(shortcuts_path):
        print(f"Error: shortcuts.xml not found: {shortcuts_path}", file=sys.stderr)
        sys.exit(1)
    try:
        root = ET.parse(shortcuts_path).getroot()
    except ET.ParseError as exc:
        print(f"Invalid shortcuts XML ({shortcuts_path}): {exc}", file=sys.stderr)
        sys.exit(1)

    shortcuts = root.findall("shortcut")
    if not shortcuts:
        print("shortcuts.xml defines zero shortcuts", file=sys.stderr)
        sys.exit(1)

    for shortcut in shortcuts:
        sid = shortcut.attrib.get(f"{ANDROID_NS}shortcutId", "<unknown>")
        intents = shortcut.findall("intent")
        if len(intents) != 1:
            print(f"Shortcut {sid!r} must define exactly one intent", file=sys.stderr)
            sys.exit(1)
        target_class = intents[0].attrib.get(f"{ANDROID_NS}targetClass", "")
        if target_class != SHORTCUT_TRAMPOLINE_ACTIVITY:
            print(
                f"Shortcut {sid!r} must target {SHORTCUT_TRAMPOLINE_ACTIVITY}, got {target_class!r}",
                file=sys.stderr,
            )
            sys.exit(1)
        data = intents[0].attrib.get(f"{ANDROID_NS}data", "")
        if not data.startswith("https://mowery.dev/") or "cliploop" in data.lower():
            print(f"Shortcut {sid!r} has invalid target URI: {data!r}", file=sys.stderr)
            sys.exit(1)
    return len(shortcuts)


def check_manifest(manifest_path: str) -> list[str]:
    if not os.path.isfile(manifest_path):
        print(f"Error: Merged release manifest not found: {manifest_path}", file=sys.stderr)
        sys.exit(1)

    try:
        root = ET.parse(manifest_path).getroot()
    except ET.ParseError as exc:
        print(f"Invalid manifest XML ({manifest_path}): {exc}", file=sys.stderr)
        sys.exit(1)

    app = root.find("application")
    if app is None:
        print("Merged manifest missing <application> element", file=sys.stderr)
        sys.exit(1)

    activities = {el.attrib.get(f"{ANDROID_NS}name", ""): el for el in app.findall("activity")}
    services = {el.attrib.get(f"{ANDROID_NS}name", "") for el in app.findall("service")}

    launcher = activities.get(LAUNCHER_ACTIVITY)
    if launcher is None:
        print(f"Merged manifest is missing {LAUNCHER_ACTIVITY}", file=sys.stderr)
        sys.exit(1)
    if MANAGE_DATA_ACTIVITY not in activities:
        print(
            f"Merged manifest is missing {MANAGE_DATA_ACTIVITY} (required by LauncherActivity.launchTwa)",
            file=sys.stderr,
        )
        sys.exit(1)
    trampoline = activities.get(SHORTCUT_TRAMPOLINE_ACTIVITY)
    if trampoline is None:
        print(f"Merged manifest is missing {SHORTCUT_TRAMPOLINE_ACTIVITY}", file=sys.stderr)
        sys.exit(1)
    if trampoline.attrib.get(f"{ANDROID_NS}exported") != "true":
        print(f"{SHORTCUT_TRAMPOLINE_ACTIVITY} must be android:exported=\"true\"", file=sys.stderr)
        sys.exit(1)

    if "com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity" in activities:
        print("Merged manifest must not declare unused NotificationPermissionRequestActivity", file=sys.stderr)
        sys.exit(1)
    if "com.google.androidbrowserhelper.trusted.WebViewFallbackActivity" in activities:
        print("Merged manifest must not declare unused WebViewFallbackActivity", file=sys.stderr)
        sys.exit(1)
    if "com.google.androidbrowserhelper.trusted.DelegationService" in services:
        print("Merged manifest must not declare unused DelegationService", file=sys.stderr)
        sys.exit(1)

    check_intent_filters(launcher)
    check_launcher_metadata(launcher)

    perms = [el.attrib.get(f"{ANDROID_NS}name", "") for el in root.findall("uses-permission")]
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
    parser.add_argument("--shortcuts", default=DEFAULT_SHORTCUTS_PATH)
    parser.add_argument(
        "--require-signed",
        action="store_true",
        help="Fail if the AAB lacks META-INF signature files or fails jarsigner verification",
    )
    args = parser.parse_args()

    has_map, so_count, is_signed = check_aab(args.aab, require_signed=args.require_signed)
    perms = check_manifest(args.manifest)
    shortcut_count = check_shortcuts(args.shortcuts)
    print(
        f"TWA compliance passed: signed={is_signed}, proguard_map={has_map}, "
        f"native_so_count={so_count} (16KB clean), shortcuts={shortcut_count} (trampoline), "
        f"uses-permissions={perms}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
