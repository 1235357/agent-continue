import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "native/bootstrap/WindowsSetupGui.cs"
VERSION_PATTERN = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\Z")
HASH_PATTERN = re.compile(r"[0-9a-f]{64}\Z")
ENTRY_FIELDS = {"format", "version", "releaseTag", "entryUrl", "entrySha256", "sumsSha256"}
PAYLOAD_LIMITS = {"agent-continue-setup.zip": 64 * 1024 * 1024,
                  "install.ps1": 4 * 1024 * 1024, "SHA256SUMS.txt": 4 * 1024 * 1024}
OUTPUT_LIMIT = 32 * 1024 * 1024
RECEIPT_LIMIT = 64 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def regular_bytes(path, limit):
    path = Path(path)
    for parent in (path, *path.parents):
        if parent.is_symlink() or getattr(parent, "is_junction", lambda: False)():
            raise ValueError("graphical_installer_input_redirected")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= limit:
        raise ValueError("graphical_installer_input_size")
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
            raise ValueError("graphical_installer_input_changed")
        data = stream.read(limit + 1)
        after = os.fstat(stream.fileno())
        current = path.stat()
    if (len(data) != info.st_size or after.st_size != info.st_size or
            (current.st_dev, current.st_ino, current.st_size) != (info.st_dev, info.st_ino, info.st_size)):
        raise ValueError("graphical_installer_input_changed")
    return data


def verified_payloads(release_directory):
    release_directory = Path(release_directory)
    sums = regular_bytes(release_directory / "SHA256SUMS.txt", PAYLOAD_LIMITS["SHA256SUMS.txt"])
    if not sums.endswith(b"\n") or any(value > 127 for value in sums):
        raise ValueError("graphical_installer_checksum")
    rows = {}
    for line in sums.decode("ascii").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9@_.+/-]+)", line)
        if not match or match.group(2).lower() in rows:
            raise ValueError("graphical_installer_checksum")
        rows[match.group(2).lower()] = match.group(1)
    payload = {}
    for name in ("agent-continue-setup.zip", "install.ps1"):
        if name not in rows:
            raise ValueError("graphical_installer_checksum")
        data = regular_bytes(release_directory / name, PAYLOAD_LIMITS[name])
        if digest(data) != rows[name]:
            raise ValueError("graphical_installer_checksum")
        payload[name] = data
    return payload, sums


def validate_release(repo, release_directory, receipt, version, node):
    command = [node, str(Path(repo) / "scripts/prepare-npm-payload.mjs"), "--setup-entry-json",
               "--combined-release-dir", str(Path(release_directory).resolve()),
               "--combined-release-receipt", str(Path(receipt).resolve())]
    result = subprocess.run(command, capture_output=True, timeout=45, check=False, shell=False,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode != 0 or result.stderr or len(result.stdout) > 4096:
        raise ValueError("graphical_installer_release")
    try:
        value = json.loads(result.stdout)
    except (UnicodeError, ValueError):
        raise ValueError("graphical_installer_release") from None
    if (not isinstance(value, dict) or set(value) != ENTRY_FIELDS
            or value["format"] != "agent-continue-windows-setup-entry" or type(value["version"]) is not int
            or value["version"] != 1 or value["releaseTag"] != "v" + version
            or value["entryUrl"] != f"https://github.com/Spartina-Technology/agent-continue/releases/download/v{version}/install.ps1"
            or any(not isinstance(value[key], str) or not HASH_PATTERN.fullmatch(value[key])
                   for key in ("entrySha256", "sumsSha256"))):
        raise ValueError("graphical_installer_release")
    return value


def generated_source(payload, sums, version, template_bytes=None):
    template_bytes = template_bytes if template_bytes is not None else regular_bytes(SOURCE, 1024 * 1024)
    template = template_bytes.decode("utf-8")
    replacements = {
        "__RELEASE_TAG__": "v" + version,
        "__SETUP_ARCHIVE__": base64.b64encode(payload["agent-continue-setup.zip"]).decode("ascii"),
        "__INSTALL_SCRIPT__": base64.b64encode(payload["install.ps1"]).decode("ascii"),
        "__CHECKSUM_LIST__": base64.b64encode(sums).decode("ascii"),
        "__SETUP_SHA256__": digest(payload["agent-continue-setup.zip"]),
        "__INSTALLER_SHA256__": digest(payload["install.ps1"]),
        "__SUMS_SHA256__": digest(sums),
    }
    for marker, value in replacements.items():
        if template.count(marker) != 1:
            raise ValueError("graphical_installer_source_marker")
        template = template.replace(marker, value)
    if re.search(r"__[A-Z0-9_]+__", template):
        raise ValueError("graphical_installer_source_marker")
    return template.encode("utf-8")


def write_build_receipt(path, value):
    data = (json.dumps(value, separators=(",", ":")) + "\n").encode("utf-8")
    if len(data) > RECEIPT_LIMIT:
        raise ValueError("graphical_installer_receipt_size")
    created = False
    try:
        with path.open("xb") as stream:
            created = True
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if regular_bytes(path, RECEIPT_LIMIT) != data:
            raise ValueError("graphical_installer_receipt_changed")
    except Exception:
        if created:
            try:
                path.unlink()
            except OSError:
                pass
        raise


def verify_pe_x64(data):
    if len(data) < 512 or data[:2] != b"MZ":
        raise ValueError("graphical_installer_architecture")
    offset = int.from_bytes(data[0x3C:0x40], "little")
    if offset < 64 or offset > len(data) - 26 or data[offset:offset + 4] != b"PE\0\0":
        raise ValueError("graphical_installer_architecture")
    if int.from_bytes(data[offset + 4:offset + 6], "little") != 0x8664 or int.from_bytes(data[offset + 24:offset + 26], "little") != 0x20B:
        raise ValueError("graphical_installer_architecture")


def build_graphical_installer(repo, release_directory, receipt, output, version, *, node="node", csc=None,
                              receipt_output=None):
    if not isinstance(version, str) or not VERSION_PATTERN.fullmatch(version):
        raise ValueError("graphical_installer_version")
    output = Path(output).absolute()
    if output.exists() or output.is_symlink() or not output.parent.is_dir():
        raise ValueError("graphical_installer_output_exists")
    receipt_output = Path(receipt_output).absolute() if receipt_output is not None else None
    if receipt_output is not None and (receipt_output == output or receipt_output.exists() or
            receipt_output.is_symlink() or not receipt_output.parent.is_dir()):
        raise ValueError("graphical_installer_receipt_exists")
    entry = validate_release(repo, release_directory, receipt, version, node)
    if entry["entrySha256"] != digest(regular_bytes(Path(release_directory) / "install.ps1", PAYLOAD_LIMITS["install.ps1"])):
        raise ValueError("graphical_installer_release")
    payload, sums = verified_payloads(release_directory)
    if entry["sumsSha256"] != digest(sums):
        raise ValueError("graphical_installer_release")
    template = regular_bytes(Path(repo) / "native/bootstrap/WindowsSetupGui.cs", 1024 * 1024)
    source = generated_source(payload, sums, version, template)
    csc = csc or str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe")
    created = False
    try:
        with tempfile.TemporaryDirectory(prefix="ac-graphical-build-") as temporary:
            temporary = Path(temporary)
            generated = temporary / "WindowsSetupGui.cs"
            candidate = temporary / "installer.exe"
            generated.write_bytes(source)
            command = [csc, "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/deterministic+",
                       f"/out:{candidate}", str(generated)]
            result = subprocess.run(command, capture_output=True, timeout=120, check=False, shell=False,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            deterministic = True
            if (result.returncode != 0 and b"CS2007" in result.stdout and
                    b"/deterministic+" in result.stdout):
                deterministic = False
                if candidate.exists() or candidate.is_symlink():
                    candidate.unlink()
                command.remove("/deterministic+")
                result = subprocess.run(command, capture_output=True, timeout=120, check=False, shell=False,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode != 0 or result.stdout or result.stderr:
                raise ValueError("graphical_installer_compile")
            data = regular_bytes(candidate, OUTPUT_LIMIT)
            verify_pe_x64(data)
            with output.open("xb") as stream:
                created = True
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            if regular_bytes(output, OUTPUT_LIMIT) != data:
                raise ValueError("graphical_installer_output_changed")
            result = {"format": "agent-continue-windows-graphical-installer-build", "version": 1,
                "releaseTag": "v" + version, "arch": "x64", "output": str(output),
                "byteLength": len(data), "sha256": digest(data), "deterministic": deterministic,
                "sourceSha256": digest(template), "generatedSourceSha256": digest(source),
                "payloadSha256": {name: digest(value) for name, value in (
                  ("agent-continue-setup.zip", payload["agent-continue-setup.zip"]),
                  ("install.ps1", payload["install.ps1"]), ("SHA256SUMS.txt", sums))},
                "signed": False, "installed": False, "published": False}
            if receipt_output is not None:
                write_build_receipt(receipt_output, result)
    except Exception:
        if created:
            try:
                output.unlink()
            except OSError:
                pass
        raise
    return result


def main():
    parser = argparse.ArgumentParser(description="Build an unsigned current-user Windows setup GUI; never run, sign, install or publish it.")
    parser.add_argument("--release-dir", required=True)
    parser.add_argument("--receipt", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--receipt-output")
    parser.add_argument("--version")
    parser.add_argument("--node", default="node")
    parser.add_argument("--csc")
    args = parser.parse_args()
    version = args.version or json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    try:
        result = build_graphical_installer(ROOT, args.release_dir, args.receipt, args.output,
                                           version, node=args.node, csc=args.csc,
                                           receipt_output=args.receipt_output)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        parser.exit(1, (str(error) if re.fullmatch(r"[a-z_]{1,80}", str(error)) else "graphical_installer_build_failed") + "\n")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
