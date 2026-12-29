import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "companion"))
import host
import install


class CompanionTests(unittest.TestCase):
    def test_native_protocol_and_install(self):
        extension = "b" * 32
        with tempfile.TemporaryDirectory() as tmp:
            manifest = install.install(extension, "brave", Path(tmp))
            self.assertEqual(manifest.parent, Path(tmp) / "Google/Chrome/NativeMessagingHosts")
            self.assertEqual(install.install(extension, "chrome", Path(tmp)), manifest)
            config = json.loads(manifest.read_text())
            self.assertEqual(config["allowed_origins"], ["chrome-extension://" + extension + "/"])
            self.assertEqual(install.install(extension, "brave", Path(tmp)), manifest)
            with self.assertRaises(ValueError):
                install.install("a" * 32, "brave", Path(tmp))
            binary = Path(config["path"])
            self.assertEqual(binary.stat().st_mode & 0o777, 0o700)
            wrong = subprocess.run([sys.executable, binary, "chrome-extension://wrong/"], capture_output=True)
            self.assertNotEqual(wrong.returncode, 0)
            for data in (struct.pack("=I", 2) + b"{}", struct.pack("=I", 9000000)):
                output = subprocess.check_output([sys.executable, binary, *config["allowed_origins"]], input=data)
                self.assertEqual(struct.unpack("=I", output[:4])[0], len(output) - 4)
                self.assertFalse(json.loads(output[4:])["ok"])

    def test_model_mapping_and_seat_gates(self):
        self.assertEqual(host.model_for("anthropic/claude-opus-5.6", "team", False), "claude-opus-5-6")
        self.assertEqual(host.model_for("google/gemini-helium", ["gemini-helium-medium"], False), "gemini-helium-medium")
        fable = "anthropic/claude-fable-5.2"
        self.assertEqual(host.model_for(fable, "team", True), "claude-fable-5-2")
        for model, account in [(fable, "team"), (fable, "pro"), ("openai/--config", "ChatGPT"),
                               ("google/gemini-4-neon", ["gemini-helium-low"]),
                               ("anthropic/claude-opus-5.6:batch", "max")]:
            with self.assertRaises(host.Failure):
                host.model_for(model, account, False)

    @patch("host.run")
    def test_no_api_key_login_or_credentials_inherited(self, run):
        self.assertEqual(set(host.ENV), {"PATH", "HOME", "USER", "LANG", "TERM", "NO_COLOR"})
        for provider, status in [("openai", "Logged in using an API key"),
                                 ("anthropic", '{"loggedIn":true,"authMethod":"api_key"}')]:
            run.return_value = (status, "")
            with self.assertRaises(host.Failure) as exc:
                host.check(provider, "/tmp")
            self.assertEqual(exc.exception.code, "login")

    @patch("host.run")
    def test_only_final_answers_are_returned_and_documents_stay_off_argv(self, run):
        cases = [
            ("openai/gpt-6.3-astra", "Logged in using ChatGPT",
             '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'),
            ("anthropic/claude-sonnet-5.6", '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"team"}',
             '{"subtype":"success","result":"ok"}'),
            ("google/gemini-helium", "gemini-helium-medium\tGemini",
             '{"event":"init"}\n{"event":"result","result":{"status":"SUCCESS","response":"ok"}}')
        ]
        for model, status, out in cases:
            run.side_effect = [(status, ""), (out, "")]
            request = {"type": "generate", "model": model, "system": "Review the draft.",
                       "messages": [{"role": "user", "content": "Sensitive draft 日本語"}]}
            self.assertEqual(host.handle(request)["text"], "ok")
            client, args, cwd, data = run.call_args.args
            self.assertIn("Sensitive draft 日本語", data)
            self.assertNotIn("Sensitive draft", str(args))
            self.assertFalse(Path(cwd).exists())
            if client == "agy":
                settings = json.loads(args[args.index("--settings") + 1])
                self.assertFalse(settings["useG1Credits"])
                self.assertEqual(settings["toolPermission"], "strict")

    def test_quota_detection_does_not_expose_stderr(self):
        for error, code in [("usage_limit_reached", "quota"), ("You've hit your limit", "quota"),
                            ("QUOTA_EXHAUSTED", "quota"), ("context length exceeded", "client"),
                            ("not signed in", "login"), ("invalid model", "model")]:
            with self.assertRaises(host.Failure) as exc:
                host.fail_run("client", error + " confidential text")
            self.assertEqual(exc.exception.code, code)
            self.assertNotIn("confidential", str(exc.exception))


if __name__ == "__main__":
    unittest.main()
