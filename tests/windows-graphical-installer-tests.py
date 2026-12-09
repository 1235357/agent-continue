import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

REPO = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("windows_graphical_installer", REPO / "scripts/build-windows-graphical-installer.py")
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pe_bytes(machine=0x8664):
    data = bytearray(512)
    data[:2] = b"MZ"
    data[0x3C:0x40] = (128).to_bytes(4, "little")
    data[128:132] = b"PE\0\0"
    data[132:134] = machine.to_bytes(2, "little")
    data[152:154] = (0x20B).to_bytes(2, "little")
    return bytes(data)


class WindowsGraphicalInstallerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ac-graphical-installer-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.release = self.root / "release"
        self.release.mkdir()
        self.version = "3.0.0"
        self.setup = b"PK\x03\x04inert setup archive; never execute\n"
        self.installer = ("$script:acReleaseTag = 'v3.0.0'\n"
                          "$script:acAdministratorInstallerSha256 = '" + "a" * 64 + "'\n"
                          "# inert installer; never execute\n").encode("ascii")
        self.sums = (f"{digest(self.installer)}  install.ps1\n"
                     f"{digest(self.setup)}  agent-continue-setup.zip\n").encode("ascii")
        (self.release / "agent-continue-setup.zip").write_bytes(self.setup)
        (self.release / "install.ps1").write_bytes(self.installer)
        (self.release / "SHA256SUMS.txt").write_bytes(self.sums)
        self.receipt = self.root / "receipt.json"
        self.receipt.write_text(json.dumps({"built": True, "combinedBuilt": True,
            "deliveryContract": "combined-public", "releaseTag": "v3.0.0", "installed": False,
            "published": False, "administratorBundleVerified": True, "administratorStagerPlan": True,
            "assets": {"agent-continue-setup.zip": digest(self.setup), "install.ps1": digest(self.installer),
                       "SHA256SUMS.txt": digest(self.sums)}}), encoding="utf-8")
        self.output = self.root / "agent-continue-windows-x64-setup.exe"
        self.entry = {"format": "agent-continue-windows-setup-entry", "version": 1,
            "releaseTag": "v3.0.0", "entryUrl": "https://github.com/Spartina-Technology/agent-continue/releases/download/v3.0.0/install.ps1",
            "entrySha256": digest(self.installer), "sumsSha256": digest(self.sums)}

    def run_build(self, *, machine=0x8664, node_result=None, csc_result=None, receipt_output=None):
        calls = []

        def run(command, **kwargs):
            calls.append((command, kwargs))
            if "--setup-entry-json" in command:
                return node_result or subprocess.CompletedProcess(command, 0,
                    stdout=json.dumps(self.entry).encode() + b"\n", stderr=b"")
            output = Path(next(item for item in command if item.startswith("/out:"))[5:].split(",", 1)[0])
            output.write_bytes(csc_result if isinstance(csc_result, bytes) else pe_bytes(machine))
            return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

        with mock.patch.object(builder.subprocess, "run", side_effect=run):
            result = builder.build_graphical_installer(REPO, self.release, self.receipt,
                self.output, self.version, node="node", csc="csc.exe", receipt_output=receipt_output)
        return result, calls

    def test_gui_source_requires_manual_current_user_consent_and_never_claims_connection(self):
        source = (REPO / "native/bootstrap/WindowsSetupGui.cs").read_text(encoding="utf-8")
        self.assertIn("[STAThread]", source)
        self.assertIn("Application.Run", source)
        self.assertIn("accept-install", source)
        self.assertIn("PromptForConnection", source)
        self.assertIn("not connected", source)
        self.assertIn("Checked", source)
        self.assertRegex(source, r"\^\[a-p\]\{32\}\$")
        for forbidden in ("runas", "RegistryKey", "HttpClient", "WebRequest", "Administrator",
                          "Application.EnableVisualStyles();\n        Process.Start"):
            self.assertNotIn(forbidden, source)

    def test_build_verifies_public_inputs_and_compiles_without_running_or_signing(self):
        result, calls = self.run_build()
        self.assertTrue(self.output.is_file())
        self.assertEqual(self.output.read_bytes(), pe_bytes())
        self.assertEqual(result["arch"], "x64")
        self.assertEqual(result["releaseTag"], "v3.0.0")
        self.assertEqual(result["byteLength"], 512)
        self.assertEqual(result["sha256"], digest(pe_bytes()))
        self.assertIs(result["signed"], False)
        self.assertIs(result["installed"], False)
        self.assertIs(result["published"], False)
        self.assertEqual(len(calls), 2)
        self.assertIn("--setup-entry-json", calls[0][0])
        compile_command = calls[1][0]
        self.assertIn("/target:winexe", compile_command)
        self.assertIn("/platform:x64", compile_command)
        self.assertIn("/deterministic+", compile_command)
        self.assertFalse(any(item.lower().startswith(("/sign", "/keyfile", "/delaysign")) for item in compile_command))
        self.assertTrue(all(call[1]["shell"] is False for call in calls))
        self.assertIs(result["deterministic"], True)
        self.assertEqual(result["sourceSha256"], digest((REPO / "native/bootstrap/WindowsSetupGui.cs").read_bytes()))
        self.assertEqual(result["generatedSourceSha256"], digest(builder.generated_source(
            {"agent-continue-setup.zip": self.setup, "install.ps1": self.installer}, self.sums, self.version)))
        self.assertEqual(result["payloadSha256"], {
            "agent-continue-setup.zip": digest(self.setup),
            "install.ps1": digest(self.installer),
            "SHA256SUMS.txt": digest(self.sums),
        })

    def test_legacy_compiler_falls_back_without_claiming_determinism(self):
        calls = []

        def run(command, **kwargs):
            calls.append((list(command), kwargs))
            if "--setup-entry-json" in command:
                return subprocess.CompletedProcess(command, 0,
                    stdout=json.dumps(self.entry).encode() + b"\n", stderr=b"")
            if "/deterministic+" in command:
                return subprocess.CompletedProcess(command, 1,
                    stdout=b"fatal error CS2007: Unrecognized option: '/deterministic+'\r\n", stderr=b"")
            output = Path(next(item for item in command if item.startswith("/out:"))[5:].split(",", 1)[0])
            output.write_bytes(pe_bytes())
            return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

        with mock.patch.object(builder.subprocess, "run", side_effect=run):
            result = builder.build_graphical_installer(REPO, self.release, self.receipt,
                self.output, self.version, node="node", csc="csc.exe")
        self.assertIs(result["deterministic"], False)
        self.assertEqual(len(calls), 3)
        self.assertIn("/deterministic+", calls[1][0])
        self.assertNotIn("/deterministic+", calls[2][0])
        self.assertEqual(self.output.read_bytes(), pe_bytes())

    def test_build_reads_the_gui_template_from_the_selected_repository(self):
        selected = self.root / "selected-repo"
        template = (REPO / "native/bootstrap/WindowsSetupGui.cs").read_bytes() + b"\n// selected checkout\n"
        (selected / "native/bootstrap").mkdir(parents=True)
        (selected / "native/bootstrap/WindowsSetupGui.cs").write_bytes(template)

        def run(command, **kwargs):
            if "--setup-entry-json" in command:
                return subprocess.CompletedProcess(command, 0,
                    stdout=json.dumps(self.entry).encode() + b"\n", stderr=b"")
            output = Path(next(item for item in command if item.startswith("/out:"))[5:].split(",", 1)[0])
            output.write_bytes(pe_bytes())
            return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

        with mock.patch.object(builder, "validate_release", return_value=self.entry), \
                mock.patch.object(builder.subprocess, "run", side_effect=run):
            result = builder.build_graphical_installer(selected, self.release, self.receipt,
                self.output, self.version, node="node", csc="csc.exe")
        self.assertEqual(result["sourceSha256"], digest(template))
        self.assertEqual(result["generatedSourceSha256"], digest(builder.generated_source(
            {"agent-continue-setup.zip": self.setup, "install.ps1": self.installer},
            self.sums, self.version, template)))

    def test_build_writes_a_canonical_utf8_receipt_without_a_bom(self):
        receipt_output = self.root / "build-receipt.json"
        result, _ = self.run_build(receipt_output=receipt_output)
        expected = (json.dumps(result, separators=(",", ":")) + "\n").encode("utf-8")
        self.assertEqual(receipt_output.read_bytes(), expected)
        self.assertFalse(receipt_output.read_bytes().startswith(b"\xef\xbb\xbf"))
        self.assertEqual(json.loads(receipt_output.read_text(encoding="utf-8")), result)

    def test_build_refuses_an_existing_receipt_before_reading_or_compiling(self):
        receipt_output = self.root / "build-receipt.json"
        receipt_output.write_bytes(b"preserve")
        with mock.patch.object(builder.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "graphical_installer_receipt_exists"):
                builder.build_graphical_installer(REPO, self.release, self.receipt,
                    self.output, self.version, node="node", csc="csc.exe", receipt_output=receipt_output)
        run.assert_not_called()
        self.assertFalse(self.output.exists())
        self.assertEqual(receipt_output.read_bytes(), b"preserve")

    def test_receipt_write_failure_removes_only_the_new_output_and_partial_receipt(self):
        receipt_output = self.root / "build-receipt.json"

        def run(command, **kwargs):
            if "--setup-entry-json" in command:
                return subprocess.CompletedProcess(command, 0,
                    stdout=json.dumps(self.entry).encode() + b"\n", stderr=b"")
            output = Path(next(item for item in command if item.startswith("/out:"))[5:].split(",", 1)[0])
            output.write_bytes(pe_bytes())
            return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

        with mock.patch.object(builder.subprocess, "run", side_effect=run), \
                mock.patch.object(builder.os, "fsync", side_effect=[None, OSError("receipt sync failed")]):
            with self.assertRaisesRegex(OSError, "receipt sync failed"):
                builder.build_graphical_installer(REPO, self.release, self.receipt,
                    self.output, self.version, node="node", csc="csc.exe", receipt_output=receipt_output)
        self.assertFalse(self.output.exists())
        self.assertFalse(receipt_output.exists())

    def test_build_refuses_tampered_inputs_before_compilation(self):
        (self.release / "agent-continue-setup.zip").write_bytes(self.setup + b"tampered")
        valid = subprocess.CompletedProcess([], 0, stdout=json.dumps(self.entry).encode() + b"\n", stderr=b"")
        with mock.patch.object(builder.subprocess, "run", side_effect=[valid]) as run:
            with self.assertRaisesRegex(ValueError, "graphical_installer_checksum"):
                builder.build_graphical_installer(REPO, self.release, self.receipt,
                    self.output, self.version, node="node", csc="csc.exe")
        self.assertEqual(run.call_count, 1)
        self.assertFalse(self.output.exists())

    def test_build_refuses_existing_output_without_reading_or_compiling(self):
        self.output.write_bytes(b"preserve")
        with mock.patch.object(builder.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "graphical_installer_output_exists"):
                builder.build_graphical_installer(REPO, self.release, self.receipt,
                    self.output, self.version, node="node", csc="csc.exe")
        run.assert_not_called()
        self.assertEqual(self.output.read_bytes(), b"preserve")

    def test_build_refuses_wrong_machine_and_removes_its_candidate(self):
        with self.assertRaisesRegex(ValueError, "graphical_installer_architecture"):
            self.run_build(machine=0xAA64)
        self.assertFalse(self.output.exists())

    def test_build_refuses_invalid_node_projection_without_compilation(self):
        invalid = subprocess.CompletedProcess([], 0, stdout=b"{}\n", stderr=b"")
        with mock.patch.object(builder.subprocess, "run", return_value=invalid) as run:
            with self.assertRaisesRegex(ValueError, "graphical_installer_release"):
                builder.build_graphical_installer(REPO, self.release, self.receipt,
                    self.output, self.version, node="node", csc="csc.exe")
        self.assertEqual(run.call_count, 1)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
