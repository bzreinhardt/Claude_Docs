#!/usr/bin/python3
"""Install a user-scoped native messaging host for one unpacked extension."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from host import HOST

# Brave overrides DIR_USER_NATIVE_MESSAGING in brave-core/app/brave_main_delegate.cc
# to use Chrome's directory on macOS, even when Chrome isn't installed.
BROWSERS = {"brave": "Google/Chrome", "chrome": "Google/Chrome"}


def write_file(path, data, mode):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    source = Path(tmp.name)
    source.chmod(mode)
    source.replace(path)


def build_pdf_reader():
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / "pdf-text"
        subprocess.run(["/usr/bin/swiftc", "-module-cache-path", str(Path(tmp) / "modules"),
                        str(Path(__file__).with_name("pdf-text.swift")), "-o", str(binary)], check=True)
        return binary.read_bytes()


def install(extension_id, browser, support):
    if not re.fullmatch("[a-p]{32}", extension_id):
        raise ValueError("Expected the 32-letter ID from the extension details page.")
    directory = support / "Docs Editor" / extension_id
    binary = directory / "host.py"
    manifest = support / BROWSERS[browser] / "NativeMessagingHosts" / (HOST + ".json")
    entry = {
        "name": HOST,
        "description": "Google Docs Editor subscription companion",
        "path": str(binary),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id}/"]
    }
    if manifest.exists() and json.loads(manifest.read_text()) != entry:
        raise ValueError(f"A different host is already registered in {manifest}.")
    if sys.platform == "darwin":
        write_file(directory / "pdf-text", build_pdf_reader(), 0o700)
    write_file(binary, Path(__file__).with_name("host.py").read_bytes(), 0o700)
    write_file(manifest, (json.dumps(entry, indent=2) + "\n").encode(), 0o600)
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extension_id")
    parser.add_argument("--browser", choices=BROWSERS, default="brave")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("This installer supports macOS only.")
    print(install(args.extension_id, args.browser, Path.home() / "Library/Application Support"))
