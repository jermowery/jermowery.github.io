#!/usr/bin/env python3
"""Sync Recipes TWA (dev.mowery.recipes) store listing text and graphics to Google Play API v3."""

from __future__ import annotations

import base64
import json
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

PACKAGE_NAME = "dev.mowery.recipes"
LANGUAGES = ("en-US", "de-DE", "pt-BR")
API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3"
UPLOAD_BASE = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3"
SCOPE = "https://www.googleapis.com/auth/androidpublisher"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def mint_access_token(sa: dict) -> str:
    now = int(time.time())
    header = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode("utf-8"))
    claims = b64url(
        json.dumps(
            {
                "iss": sa["client_email"],
                "scope": SCOPE,
                "aud": "https://oauth2.googleapis.com/token",
                "iat": now,
                "exp": now + 3600,
            }
        ).encode("utf-8")
    )
    signing_input = f"{header}.{claims}".encode("ascii")

    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=True) as key_file:
        key_file.write(sa["private_key"])
        key_file.flush()
        sig = subprocess.check_output(
            ["openssl", "dgst", "-sha256", "-sign", key_file.name],
            input=signing_input,
        )

    assertion = f"{header}.{claims}.{b64url(sig)}"
    body = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))["access_token"]


def api_request(
    method: str,
    url: str,
    token: str,
    body: bytes | None = None,
    content_type: str = "application/json",
) -> tuple[int, dict | str]:
    headers = {"Authorization": f"Bearer {token}"}
    if body is not None:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(raw)
        except json.JSONDecodeError:
            return err.code, raw


def mint_impersonated_access_token(sa_email: str) -> str:
    user_tok = subprocess.check_output(
        ["gcloud", "auth", "print-access-token", "--quiet"],
        text=True,
    ).strip()
    quota_project = sa_email.split("@", 1)[1].split(".", 1)[0]
    url = f"https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{sa_email}:generateAccessToken"
    body = json.dumps({"scope": [SCOPE]}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {user_tok}",
            "X-Goog-User-Project": quota_project,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))["accessToken"]


def main() -> int:
    if len(sys.argv) == 3 and sys.argv[1] == "--impersonate":
        token = mint_impersonated_access_token(sys.argv[2])
    elif len(sys.argv) == 2 and not sys.argv[1].startswith("--"):
        sa = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
        token = mint_access_token(sa)
    else:
        print(
            f"Usage: {sys.argv[0]} <play-service-account.json> | --impersonate <sa-email>",
            file=sys.stderr,
        )
        return 2

    android_root = pathlib.Path(__file__).resolve().parent.parent
    meta_root = android_root / "fastlane" / "metadata" / "android"
    edits_url = f"{API_BASE}/applications/{PACKAGE_NAME}/edits"
    status, edit_resp = api_request("POST", edits_url, token, body=b"{}")
    if status >= 300:
        print(f"Failed to create edit ({status}): {edit_resp}", file=sys.stderr)
        return 1
    edit_id = edit_resp["id"]
    print(f"Created Play API edit: {edit_id}")

    for lang in LANGUAGES:
        meta_dir = meta_root / lang
        if not meta_dir.is_dir():
            continue
        title = (meta_dir / "title.txt").read_text(encoding="utf-8").strip()
        short_desc = (meta_dir / "short_description.txt").read_text(encoding="utf-8").strip()
        full_desc = (meta_dir / "full_description.txt").read_text(encoding="utf-8").strip()

        listing_url = f"{edits_url}/{edit_id}/listings/{lang}"
        payload = json.dumps(
            {
                "language": lang,
                "title": title,
                "shortDescription": short_desc,
                "fullDescription": full_desc,
            }
        ).encode("utf-8")
        status, resp = api_request("PUT", listing_url, token, body=payload)
        if status >= 300:
            print(f"Failed to update listing {lang} ({status}): {resp}", file=sys.stderr)
            return 1
        print(f"Updated {lang} listing text.")

        images_dir = meta_dir / "images"
        uploads: list[tuple[str, list[pathlib.Path]]] = [
            ("icon", [images_dir / "icon.png"]),
            ("featureGraphic", [images_dir / "featureGraphic.png"]),
            ("phoneScreenshots", sorted((images_dir / "phoneScreenshots").glob("*.png"))),
            ("sevenInchScreenshots", sorted((images_dir / "tenInchScreenshots").glob("*.png"))),
            ("tenInchScreenshots", sorted((images_dir / "tenInchScreenshots").glob("*.png"))),
        ]

        for image_type, files in uploads:
            existing_files = [p for p in files if p.is_file()]
            if not existing_files:
                continue
            api_request("DELETE", f"{edits_url}/{edit_id}/listings/{lang}/{image_type}", token)
            for img_path in existing_files:
                up_url = (
                    f"{UPLOAD_BASE}/applications/{PACKAGE_NAME}/edits/{edit_id}"
                    f"/listings/{lang}/{image_type}?uploadType=media"
                )
                status, up_resp = api_request(
                    "POST",
                    up_url,
                    token,
                    body=img_path.read_bytes(),
                    content_type="image/png",
                )
                if status >= 300:
                    print(
                        f"Failed uploading {lang}/{image_type} ({img_path.name}, {status}): {up_resp}",
                        file=sys.stderr,
                    )
                    return 1
                print(f"Uploaded {lang}/{image_type}: {img_path.name}")

    commit_url = f"{edits_url}/{edit_id}:commit"
    status, commit_resp = api_request("POST", commit_url, token, body=b"")
    if status == 400 and "changesNotSentForReview" in json.dumps(commit_resp):
        status, commit_resp = api_request(
            "POST", f"{commit_url}?changesNotSentForReview=true", token, body=b""
        )
    if status >= 300:
        print(f"Failed to commit edit ({status}): {commit_resp}", file=sys.stderr)
        return 1

    print(f"Committed Play API edit {edit_id} successfully.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
