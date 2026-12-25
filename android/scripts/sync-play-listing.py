#!/usr/bin/env python3
"""Sync Recipes TWA (dev.mowery.recipes) store listing text and graphics to Google Play API v3."""

from __future__ import annotations

import base64
import json
import os
import pathlib
import re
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
TOKEN_URL = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/androidpublisher"

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TITLE_LEN = 30
MAX_SHORT_DESC_LEN = 80
MAX_FULL_DESC_LEN = 4000

SA_EMAIL_RE = re.compile(r"^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.iam\.gserviceaccount\.com$")
GCP_PROJECT_RE = re.compile(r"^[a-z][a-z0-9-]{4,28}[a-z0-9]$")
EDIT_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def ensure_https_url(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError(f"Refusing non-HTTPS URL: {url}")


def validate_service_account(sa: object) -> tuple[str, str]:
    if not isinstance(sa, dict):
        raise ValueError("Service account JSON must be an object")
    client_email = sa.get("client_email")
    private_key = sa.get("private_key")
    if not isinstance(client_email, str) or "@" not in client_email:
        raise ValueError("Service account JSON missing valid client_email")
    if not isinstance(private_key, str) or not private_key.strip().startswith("-----BEGIN "):
        raise ValueError("Service account JSON missing valid PEM private_key")
    return client_email.strip(), private_key


def mint_access_token(sa: object) -> str:
    client_email, private_key = validate_service_account(sa)
    now = int(time.time())
    header = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode("utf-8"))
    claims = b64url(
        json.dumps(
            {
                "iss": client_email,
                "scope": SCOPE,
                "aud": TOKEN_URL,
                "iat": now,
                "exp": now + 3600,
            }
        ).encode("utf-8")
    )
    signing_input = f"{header}.{claims}".encode("ascii")

    fd, key_path = tempfile.mkstemp(prefix="play-sa-key-", suffix=".pem")
    try:
        os.chmod(key_path, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as key_file:
            key_file.write(private_key)
        sig = subprocess.check_output(
            ["openssl", "dgst", "-sha256", "-sign", key_path],
            input=signing_input,
        )
    finally:
        try:
            os.unlink(key_path)
        except OSError:
            pass

    assertion = f"{header}.{claims}.{b64url(sig)}"
    body = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion,
        }
    ).encode("utf-8")
    ensure_https_url(TOKEN_URL)
    req = urllib.request.Request(
        TOKEN_URL,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
        token = payload.get("access_token")
        if not isinstance(token, str) or not token:
            raise RuntimeError("OAuth token endpoint returned no access_token")
        return token


def api_request(
    method: str,
    url: str,
    token: str,
    body: bytes | None = None,
    content_type: str = "application/json",
) -> tuple[int, dict | str]:
    ensure_https_url(url)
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
    if not SA_EMAIL_RE.fullmatch(sa_email):
        raise ValueError(f"Invalid service account email: {sa_email!r}")
    quota_project = sa_email.split("@", 1)[1].split(".", 1)[0]
    if not GCP_PROJECT_RE.fullmatch(quota_project):
        raise ValueError(f"Could not derive valid GCP project ID from {sa_email!r}")

    user_tok = subprocess.check_output(
        ["gcloud", "auth", "print-access-token", "--quiet"],
        text=True,
    ).strip()
    if not user_tok:
        raise RuntimeError("gcloud returned an empty access token")

    encoded_email = urllib.parse.quote(sa_email, safe="")
    url = f"https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{encoded_email}:generateAccessToken"
    ensure_https_url(url)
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
        payload = json.loads(resp.read().decode("utf-8"))
        token = payload.get("accessToken")
        if not isinstance(token, str) or not token:
            raise RuntimeError("IAM Credentials API returned no accessToken")
        return token


def read_listing_text(path: pathlib.Path, label: str, max_len: int) -> str:
    if not path.is_file():
        raise FileNotFoundError(f"Missing listing metadata file: {path}")
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        raise ValueError(f"Empty {label} in {path}")
    if len(text) > max_len:
        raise ValueError(f"{label} exceeds Play limit ({len(text)} > {max_len}) in {path}")
    return text


def read_validated_png(path: pathlib.Path) -> bytes:
    data = path.read_bytes()
    if len(data) == 0:
        raise ValueError(f"Empty PNG file: {path}")
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError(f"PNG file too large ({len(data)} > {MAX_IMAGE_BYTES}): {path}")
    if not data.startswith(PNG_MAGIC):
        raise ValueError(f"Invalid PNG magic header: {path}")
    return data


def main() -> int:
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--impersonate":
            token = mint_impersonated_access_token(sys.argv[2])
        elif len(sys.argv) == 2 and not sys.argv[1].startswith("--"):
            key_path = pathlib.Path(sys.argv[1])
            if not key_path.is_file():
                print(f"Service account file not found: {key_path}", file=sys.stderr)
                return 2
            sa = json.loads(key_path.read_text(encoding="utf-8"))
            token = mint_access_token(sa)
        else:
            print(
                f"Usage: {sys.argv[0]} <play-service-account.json> | --impersonate <sa-email>",
                file=sys.stderr,
            )
            return 2
    except (ValueError, json.JSONDecodeError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"Authentication setup failed: {exc}", file=sys.stderr)
        return 1

    android_root = pathlib.Path(__file__).resolve().parent.parent
    meta_root = android_root / "fastlane" / "metadata" / "android"
    if not meta_root.is_dir():
        print(f"Play metadata directory not found: {meta_root}", file=sys.stderr)
        return 1

    edits_url = f"{API_BASE}/applications/{PACKAGE_NAME}/edits"
    status, edit_resp = api_request("POST", edits_url, token, body=b"{}")
    if status >= 300 or not isinstance(edit_resp, dict):
        print(f"Failed to create edit ({status}): {edit_resp}", file=sys.stderr)
        return 1
    edit_id = edit_resp.get("id")
    if not isinstance(edit_id, str) or not EDIT_ID_RE.fullmatch(edit_id):
        print(f"Unexpected edit ID from Play API: {edit_id!r}", file=sys.stderr)
        return 1
    encoded_edit_id = urllib.parse.quote(edit_id, safe="")
    print(f"Created Play API edit: {edit_id}")

    updated_locales = 0
    for lang in LANGUAGES:
        meta_dir = meta_root / lang
        if not meta_dir.is_dir():
            continue
        try:
            title = read_listing_text(meta_dir / "title.txt", f"{lang} title", MAX_TITLE_LEN)
            short_desc = read_listing_text(
                meta_dir / "short_description.txt", f"{lang} shortDescription", MAX_SHORT_DESC_LEN
            )
            full_desc = read_listing_text(
                meta_dir / "full_description.txt", f"{lang} fullDescription", MAX_FULL_DESC_LEN
            )
        except (FileNotFoundError, ValueError) as exc:
            print(str(exc), file=sys.stderr)
            return 1

        listing_url = f"{edits_url}/{encoded_edit_id}/listings/{lang}"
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
        updated_locales += 1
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
            try:
                validated = [(p, read_validated_png(p)) for p in existing_files]
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 1

            del_status, del_resp = api_request(
                "DELETE", f"{edits_url}/{encoded_edit_id}/listings/{lang}/{image_type}", token
            )
            if del_status >= 300 and del_status != 404:
                print(
                    f"Failed clearing {lang}/{image_type} ({del_status}): {del_resp}",
                    file=sys.stderr,
                )
                return 1

            for img_path, img_bytes in validated:
                up_url = (
                    f"{UPLOAD_BASE}/applications/{PACKAGE_NAME}/edits/{encoded_edit_id}"
                    f"/listings/{lang}/{image_type}?uploadType=media"
                )
                status, up_resp = api_request(
                    "POST",
                    up_url,
                    token,
                    body=img_bytes,
                    content_type="image/png",
                )
                if status >= 300:
                    print(
                        f"Failed uploading {lang}/{image_type} ({img_path.name}, {status}): {up_resp}",
                        file=sys.stderr,
                    )
                    return 1
                print(f"Uploaded {lang}/{image_type}: {img_path.name}")

    if updated_locales == 0:
        print("No locale metadata directories found; aborting without committing empty edit.", file=sys.stderr)
        return 1

    commit_url = f"{edits_url}/{encoded_edit_id}:commit"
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
