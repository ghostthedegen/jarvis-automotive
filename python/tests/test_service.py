"""Black-box tests for the jarvis_backend --serve NDJSON service.

All data is fictional. Stdlib unittest only (no pytest).
"""

import contextlib
import io
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from jarvis_backend.__main__ import main

PYTHON_DIR = Path(__file__).resolve().parent.parent
MAX_LINE = 65536
CANARY = "CANARY-secret-7f3a91"
GOOD_SNAPSHOT = {"dtcs": ["P0301"], "battery_voltage": 12.6}


def req(id_, method, params=None):
    body = {"id": id_, "method": method}
    if params is not None:
        body["params"] = params
    return json.dumps(body).encode("utf-8") + b"\n"


def serve(payload, capture_stderr=True):
    """Run the service in-process. Returns (code, [response dicts], raw_stdout, stderr)."""
    out, err = io.BytesIO(), io.StringIO()
    with contextlib.redirect_stderr(err):
        code = main(stdin=io.BytesIO(payload), stdout=out, stderr=err, argv=["--serve"])
    raw = out.getvalue()
    lines = raw.split(b"\n")
    assert lines[-1] == b"", "stdout must end with a newline"
    return code, [json.loads(line) for line in lines[:-1]], raw, err.getvalue()


def padded_health(total_len_with_newline):
    """A valid health request whose whole line (incl newline) is exactly this long."""
    base = b'{"id":"p","method":"health","params":{"pad":""}}\n'
    pad = total_len_with_newline - len(base)
    assert pad >= 0
    line = b'{"id":"p","method":"health","params":{"pad":"' + b"x" * pad + b'"}}\n'
    assert len(line) == total_len_with_newline
    return line


class ServiceProtocolTests(unittest.TestCase):
    def test_health_request(self):
        code, resps, _, err = serve(req("h1", "health"))
        self.assertEqual(code, 0)
        self.assertEqual(err, "")
        r = resps[0]
        self.assertEqual((r["id"], r["ok"]), ("h1", True))
        res = r["result"]
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["service"], "jarvis_backend")
        self.assertEqual(res["protocol"], 1)
        self.assertEqual(res["max_line_bytes"], MAX_LINE)
        self.assertEqual(res["python"].split(".")[0], str(sys.version_info.major))
        self.assertIn("version", res)

    def test_multiple_sequential_requests_and_matching_ids(self):
        payload = (req("a", "health") + req("b", "validate_snapshot", GOOD_SNAPSHOT)
                   + req("c", "nope") + req("d", "health", {}))
        code, resps, _, _ = serve(payload)
        self.assertEqual(code, 0)
        self.assertEqual([r["id"] for r in resps], ["a", "b", "c", "d"])
        self.assertEqual([r["ok"] for r in resps], [True, True, False, True])

    def test_validate_snapshot_valid(self):
        _, resps, _, _ = serve(req("v", "validate_snapshot", GOOD_SNAPSHOT))
        self.assertTrue(resps[0]["ok"])
        self.assertIsInstance(resps[0]["result"], dict)

    def test_validate_snapshot_missing_params_is_empty_snapshot(self):
        _, resps, _, _ = serve(req("v", "validate_snapshot"))
        self.assertEqual(resps[0]["id"], "v")
        self.assertTrue(resps[0]["ok"])

    def test_invalid_params_issues(self):
        bad = {"dtcs": ["ZZZZZ"], "battery_voltage": "high"}
        code, resps, _, _ = serve(req("v", "validate_snapshot", bad) + req("n", "health"))
        self.assertEqual(code, 0)
        e = resps[0]["error"]
        self.assertFalse(resps[0]["ok"])
        self.assertEqual((resps[0]["id"], e["code"]), ("v", "invalid_params"))
        self.assertTrue(e["issues"])
        for issue in e["issues"]:
            self.assertEqual(set(issue), {"code", "path", "message"})
        self.assertTrue(resps[1]["ok"])  # still alive

    def test_unknown_method(self):
        _, resps, _, _ = serve(req("u", "format_disk") + req("n", "health"))
        self.assertEqual(resps[0]["id"], "u")
        self.assertEqual(resps[0]["error"]["code"], "unknown_method")
        self.assertNotIn("format_disk", json.dumps(resps[0]))
        self.assertTrue(resps[1]["ok"])

    def test_malformed_json_keeps_service_alive(self):
        payload = b"{not json\n" + req("n", "health")
        code, resps, _, _ = serve(payload)
        self.assertEqual(code, 0)
        self.assertEqual(resps[0], {"id": None, "ok": False, "error": {
            "code": "invalid_json", "message": resps[0]["error"]["message"]}})
        self.assertEqual(resps[1]["id"], "n")

    def test_invalid_json_variants(self):
        cases = {
            "blank": b"\n",
            "duplicate keys": b'{"id":"a","id":"b","method":"health"}\n',
            "nan": b'{"id":"a","method":"health","params":{"x":NaN}}\n',
            "infinity": b'{"id":"a","method":"health","params":{"x":Infinity}}\n',
            "neg infinity": b'{"id":"a","method":"health","params":{"x":-Infinity}}\n',
            "bad utf8": b'{"id":"a","method":"health","params":{"x":"\xff\xfe"}}\n',
            "truncated": b'{"id":"a","method":',
        }
        for name, line in cases.items():
            with self.subTest(name):
                code, resps, _, _ = serve(line + req("n", "health") if line.endswith(b"\n") else line)
                self.assertEqual(code, 0)
                self.assertEqual(resps[0]["id"], None)
                self.assertEqual(resps[0]["error"]["code"], "invalid_json")
                if len(resps) > 1:
                    self.assertTrue(resps[1]["ok"])

    def test_invalid_request_cases(self):
        cases = {
            "array": (b"[1,2]\n", None),
            "string": (b'"hi"\n', None),
            "no id": (b'{"method":"health"}\n', None),
            "numeric id": (b'{"id":5,"method":"health"}\n', None),
            "empty id": (b'{"id":"","method":"health"}\n', None),
            "long id": (json.dumps({"id": "i" * 65, "method": "health"}).encode() + b"\n", None),
            "no method": (b'{"id":"k"}\n', "k"),
            "method not string": (b'{"id":"k","method":7}\n', "k"),
            "params not object": (b'{"id":"k","method":"health","params":[1]}\n', "k"),
            "extra key": (b'{"id":"k","method":"health","extra":1}\n', "k"),
        }
        for name, (line, expected_id) in cases.items():
            with self.subTest(name):
                code, resps, _, _ = serve(line + req("n", "health"))
                self.assertEqual(code, 0)
                self.assertEqual(resps[0]["error"]["code"], "invalid_request")
                self.assertEqual(resps[0]["id"], expected_id)
                self.assertTrue(resps[1]["ok"])

    def test_id_boundaries_accepted(self):
        for id_ in ("a", "z" * 64):
            _, resps, _, _ = serve(req(id_, "health"))
            self.assertEqual(resps[0]["id"], id_)
            self.assertTrue(resps[0]["ok"])

    def test_crlf_line_endings_accepted(self):
        _, resps, _, _ = serve(b'{"id":"c","method":"health"}\r\n')
        self.assertTrue(resps[0]["ok"])

    def test_last_line_without_newline_answered(self):
        _, resps, _, _ = serve(b'{"id":"c","method":"health"}')
        self.assertEqual(resps[0]["id"], "c")


class OversizedTests(unittest.TestCase):
    def test_exact_boundary_accepted(self):
        code, resps, _, _ = serve(padded_health(MAX_LINE) + req("n", "health"))
        self.assertEqual(code, 0)
        self.assertEqual([r["id"] for r in resps], ["p", "n"])
        self.assertTrue(resps[0]["ok"])

    def test_one_over_boundary_rejected_then_next_answered(self):
        code, resps, _, _ = serve(padded_health(MAX_LINE + 1) + req("n", "health"))
        self.assertEqual(code, 0)
        self.assertEqual(len(resps), 2)
        self.assertEqual(resps[0]["id"], None)
        self.assertEqual(resps[0]["error"]["code"], "request_too_large")
        self.assertEqual(resps[1]["id"], "n")
        self.assertTrue(resps[1]["ok"])

    def test_oversized_sizes_around_chunk_edges(self):
        for size in (MAX_LINE + 2, 2 * MAX_LINE, 2 * MAX_LINE + 1, 5 * MAX_LINE + 3):
            with self.subTest(size=size):
                code, resps, _, _ = serve(padded_health(size) + req("n", "health"))
                self.assertEqual(code, 0)
                self.assertEqual([r["id"] for r in resps], [None, "n"])
                self.assertEqual(resps[0]["error"]["code"], "request_too_large")

    def test_drain_does_not_leak_into_next_request(self):
        # The tail of the oversized line looks like a complete valid request.
        junk = b'{"id":"big","method":"health","params":{"pad":"' + b"y" * (MAX_LINE + 100)
        # Make the tail part of the SAME physical line: no newline before the final one.
        line = junk + b'{"id":"leak","method":"health"}' + b'"}}\n'
        code, resps, _, _ = serve(line + req("after", "health"))
        self.assertEqual(code, 0)
        self.assertEqual([r["id"] for r in resps], [None, "after"])
        self.assertNotIn(b"leak", json.dumps(resps).encode())

    def test_oversized_at_eof_exits_zero(self):
        code, resps, _, _ = serve(b"z" * (MAX_LINE + 500))
        self.assertEqual(code, 0)
        self.assertEqual(resps[0]["error"]["code"], "request_too_large")

    def test_oversized_canary_not_echoed(self):
        line = CANARY.encode() * (MAX_LINE // len(CANARY) + 5) + b"\n"
        _, resps, raw, err = serve(line)
        self.assertNotIn(CANARY.encode(), raw)
        self.assertNotIn(CANARY, err)


class LifecycleTests(unittest.TestCase):
    def test_eof_shutdown_exit_zero_no_output(self):
        code, resps, raw, err = serve(b"")
        self.assertEqual((code, resps, raw, err), (0, [], b"", ""))

    def test_explicit_shutdown(self):
        code, resps, _, _ = serve(req("s", "shutdown") + req("never", "health"))
        self.assertEqual(code, 0)
        self.assertEqual(len(resps), 1)
        self.assertEqual(resps[0], {"id": "s", "ok": True, "result": {"status": "shutting_down"}})

    def test_requests_before_shutdown_answered(self):
        _, resps, _, _ = serve(req("a", "health") + req("s", "shutdown"))
        self.assertEqual([r["id"] for r in resps], ["a", "s"])


class OutputHygieneTests(unittest.TestCase):
    def test_stdout_json_only_one_line_per_request(self):
        payload = (req("a", "health") + b"garbage\n" + req("b", "nope") + b"\n"
                   + req("c", "validate_snapshot", {"dtcs": "x"}) + req("d", "health"))
        _, resps, raw, _ = serve(payload)
        lines = raw.split(b"\n")[:-1]
        self.assertEqual(len(lines), 6)  # six request lines, six responses
        self.assertEqual(len(resps), 6)
        self.assertTrue(raw.isascii())
        for line in lines:
            self.assertEqual(line, line.strip())
            self.assertIsInstance(json.loads(line), dict)

    def test_no_private_value_leakage(self):
        bad_snapshot = {"dtcs": [CANARY], "battery_voltage": CANARY, CANARY: CANARY}
        payload = (req("a", "health", {"note": CANARY})
                   + req("b", "validate_snapshot", bad_snapshot)
                   + req(CANARY, "health")  # invalid id: too long? keep within 64 -> valid echo
                   + req("c", CANARY)
                   + CANARY.encode() + b"\n"
                   + b'{"id":"d","method":"health","params":"' + CANARY.encode() + b'"}\n'
                   + b'{"id":"e","method":"health","' + CANARY.encode() + b'":1}\n'
                   + b'{"id":"f","method":"health","params":{"' + CANARY.encode() + b'":NaN}}\n')
        _, resps, raw, err = serve(payload)
        self.assertNotIn(CANARY, err)
        # The only place a caller-supplied value may come back is its own valid id.
        for r in resps:
            if r.get("id") == CANARY:
                continue
            self.assertNotIn(CANARY, json.dumps(r), r)
        self.assertTrue(raw.isascii())

    def test_invalid_id_never_echoed(self):
        long_id = CANARY * 5
        _, resps, raw, _ = serve(req(long_id, "health"))
        self.assertIsNone(resps[0]["id"])
        self.assertNotIn(CANARY.encode(), raw)


class SubprocessTests(unittest.TestCase):
    def run_cli(self, args, payload):
        env = dict(os.environ, PYTHONPATH="src", PYTHONDONTWRITEBYTECODE="1")
        return subprocess.run([sys.executable, "-m", "jarvis_backend", *args], input=payload,
                              capture_output=True, cwd=PYTHON_DIR, env=env, timeout=30)

    def test_real_serve_process(self):
        payload = (req("a", "health") + req("b", "validate_snapshot", GOOD_SNAPSHOT)
                   + b"{bad\n" + padded_health(MAX_LINE + 1) + req("c", "health", {"n": CANARY})
                   + req("s", "shutdown") + req("never", "health"))
        done = self.run_cli(["--serve"], payload)
        self.assertEqual(done.returncode, 0)
        self.assertEqual(done.stderr, b"")
        resps = [json.loads(line) for line in done.stdout.split(b"\n")[:-1]]
        self.assertEqual([r["id"] for r in resps], ["a", "b", None, None, "c", "s"])
        self.assertEqual(resps[3]["error"]["code"], "request_too_large")

    def test_real_serve_eof_exit_zero_silent(self):
        done = self.run_cli(["--serve"], b"")
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, b"", b""))

    def test_real_serve_stdin_closed_mid_stream_no_trace(self):
        done = self.run_cli(["--serve"], req("a", "health") + b'{"id":"b"')
        self.assertEqual(done.returncode, 0)
        self.assertNotIn(b"Traceback", done.stderr)

    def test_real_bad_argv_usage(self):
        for args in (["--bogus"], ["--serve", "extra"], ["serve"], [CANARY]):
            with self.subTest(args=args):
                done = self.run_cli(args, b"")
                self.assertEqual(done.returncode, 2)
                self.assertEqual(done.stdout, b"")
                self.assertIn(b"usage:", done.stderr)
                self.assertNotIn(CANARY.encode(), done.stderr)


class MainModeTests(unittest.TestCase):
    def test_one_shot_unchanged(self):
        out, err = io.StringIO(), io.StringIO()
        code = main(stdin=io.BytesIO(json.dumps(GOOD_SNAPSHOT).encode()), stdout=out, stderr=err)
        self.assertEqual(code, 0)
        self.assertEqual(err.getvalue(), "")
        self.assertIsInstance(json.loads(out.getvalue()), dict)

    def test_one_shot_invalid_exits_two(self):
        out, err = io.StringIO(), io.StringIO()
        code = main(stdin=io.BytesIO(b"{bad"), stdout=out, stderr=err)
        self.assertEqual((code, out.getvalue()), (2, ""))

    def test_bad_argv_usage_in_process(self):
        for argv in (["--nope"], ["--serve", "x"], ["x", "--serve"]):
            with self.subTest(argv=argv):
                out, err = io.BytesIO(), io.StringIO()
                code = main(stdin=io.BytesIO(b""), stdout=out, stderr=err, argv=argv)
                self.assertEqual(code, 2)
                self.assertEqual(out.getvalue(), b"")
                self.assertIn("usage:", err.getvalue())

    def test_main_serve_argv(self):
        out = io.BytesIO()
        code = main(stdin=io.BytesIO(req("a", "health")), stdout=out, argv=["--serve"])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue())["id"], "a")


if __name__ == "__main__":
    unittest.main()
