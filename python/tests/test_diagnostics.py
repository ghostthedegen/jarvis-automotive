"""Black-box tests for the jarvis_backend diagnostics proof of concept.

All data is fictional. Stdlib unittest only (no pytest).
"""

import io
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from jarvis_backend.__main__ import main

PYTHON_DIR = Path(__file__).resolve().parent.parent
FORBIDDEN_KEYS = {
    "diagnosis", "cause", "repair", "customer", "registration", "vin", "vehicle",
}


def run_main(payload):
    """Run main() in-process. payload is bytes or str. Returns (code, out, err)."""
    raw = payload.encode("utf-8") if isinstance(payload, str) else payload
    out, err = io.StringIO(), io.StringIO()
    code = main(stdin=io.BytesIO(raw), stdout=out, stderr=err)
    return code, out.getvalue(), err.getvalue()


def run_cli(payload):
    """Run the real CLI in a subprocess. Returns CompletedProcess (bytes)."""
    raw = payload.encode("utf-8") if isinstance(payload, str) else payload
    env = dict(os.environ, PYTHONPATH="src", PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run(
        [sys.executable, "-m", "jarvis_backend"],
        input=raw, capture_output=True, cwd=PYTHON_DIR, env=env, timeout=30,
    )


def ok_report(payload):
    code, out, err = run_main(payload)
    assert code == 0, (code, err)
    return json.loads(out)


def all_keys(node):
    if isinstance(node, dict):
        for k, v in node.items():
            yield k
            yield from all_keys(v)
    elif isinstance(node, list):
        for v in node:
            yield from all_keys(v)


VALID = {
    "dtcs": ["P0301", "U0100"],
    "battery_voltage": 12.4,
    "coolant_c": 90,
    "engine_rpm": 850,
}


class ValidInputTests(unittest.TestCase):
    def test_valid_complete_input(self):
        report = ok_report(json.dumps(VALID))
        self.assertEqual(report["status"], "ok")
        self.assertEqual(report["dtcs"], ["P0301", "U0100"])
        self.assertEqual(report["missing"], [])
        self.assertEqual(report["warnings"], [])
        self.assertEqual(report["readings"]["battery_voltage"]["value"], 12.4)
        self.assertEqual(report["readings"]["coolant_c"]["value"], 90)
        self.assertEqual(report["readings"]["engine_rpm"]["value"], 850)
        for reading in report["readings"].values():
            self.assertEqual(reading["state"], "ok")

    def test_lowercase_dtc_is_normalised_to_uppercase(self):
        report = ok_report(json.dumps({"dtcs": ["p0301", "u0100", "b1a2f", "c0abc"]}))
        self.assertEqual(report["dtcs"], ["P0301", "U0100", "B1A2F", "C0ABC"])

    def test_dtc_surrounding_whitespace_is_stripped(self):
        report = ok_report(json.dumps({"dtcs": [" p0301 "]}))
        self.assertEqual(report["dtcs"], ["P0301"])

    def test_empty_dtc_list_is_valid_and_distinct_from_absent(self):
        report = ok_report(json.dumps({"dtcs": []}))
        self.assertEqual(report["dtcs"], [])
        self.assertNotIn("dtcs", report["missing"])
        absent = ok_report(json.dumps({"battery_voltage": 12.0}))
        self.assertIsNone(absent["dtcs"])
        self.assertIn("dtcs", absent["missing"])

    def test_duplicate_dtcs_are_deduplicated_with_warning(self):
        report = ok_report(json.dumps({"dtcs": ["P0301", "p0301"]}))
        self.assertEqual(report["dtcs"], ["P0301"])
        self.assertEqual(report["status"], "warnings")
        self.assertIn("duplicate_dtc", [w["code"] for w in report["warnings"]])


class MissingOptionalTests(unittest.TestCase):
    def test_missing_optional_readings_reported(self):
        report = ok_report(json.dumps({"dtcs": ["P0301"], "battery_voltage": 12.6}))
        self.assertEqual(set(report["missing"]), {"coolant_c", "engine_rpm"})
        for name in ("coolant_c", "engine_rpm"):
            self.assertEqual(report["readings"][name]["state"], "missing")
            self.assertIsNone(report["readings"][name]["value"])
        self.assertEqual(report["readings"]["battery_voltage"]["state"], "ok")
        self.assertEqual(report["status"], "ok")

    def test_empty_object_reports_everything_missing(self):
        report = ok_report("{}")
        self.assertEqual(
            set(report["missing"]),
            {"dtcs", "battery_voltage", "coolant_c", "engine_rpm"},
        )
        self.assertIsNone(report["dtcs"])


class InvalidDtcTests(unittest.TestCase):
    BAD = [
        "X0301", "P4301", "P030", "P03011", "P0G01", "P-0301", "", "   ",
        "P0301-XX", "P 0301", "0301", "PP301", "P03١١",
    ]

    def test_invalid_dtc_rejected_without_repair(self):
        for bad in self.BAD:
            with self.subTest(bad=bad):
                code, out, err = run_main(json.dumps({"dtcs": ["P0301", bad]}))
                self.assertEqual(code, 2)
                self.assertEqual(out, "")
                self.assertIn("invalid_dtc", err)
                self.assertIn("dtcs[1]", err)

    def test_no_repaired_value_appears_anywhere(self):
        for bad in ("p03", "x0301", "P0301ZZ"):
            with self.subTest(bad=bad):
                code, out, err = run_main(json.dumps({"dtcs": [bad]}))
                self.assertEqual(code, 2)
                self.assertEqual(out, "")
                for guess in ("P0300", "P0301", "P0030", "X0301", "P0301ZZ"):
                    self.assertNotIn(guess, err)

    def test_non_string_dtc_rejected(self):
        for bad in (301, None, True, ["P0301"], {"a": 1}, 3.5):
            with self.subTest(bad=bad):
                code, out, _ = run_main(json.dumps({"dtcs": [bad]}))
                self.assertEqual((code, out), (2, ""))

    def test_dtcs_not_a_list_rejected(self):
        for bad in ("P0301", None, 5, {"a": "P0301"}):
            with self.subTest(bad=bad):
                code, out, _ = run_main(json.dumps({"dtcs": bad}))
                self.assertEqual((code, out), (2, ""))

    def test_all_bad_dtcs_reported_together(self):
        code, _, err = run_main(json.dumps({"dtcs": ["bad1", "P0301", "bad2"]}))
        self.assertEqual(code, 2)
        self.assertIn("dtcs[0]", err)
        self.assertIn("dtcs[2]", err)

    def test_too_many_dtcs_rejected(self):
        codes = ["P0301"] * 65
        code, out, _ = run_main(json.dumps({"dtcs": codes}))
        self.assertEqual((code, out), (2, ""))


class JsonErrorTests(unittest.TestCase):
    def test_malformed_json(self):
        for bad in ("{", "{'a': 1}", "not json", "", '{"a": }', '{"dtcs": [}', "{}{}"):
            with self.subTest(bad=bad):
                code, out, err = run_main(bad)
                self.assertEqual(code, 2)
                self.assertEqual(out, "")
                self.assertNotEqual(err, "")

    def test_invalid_utf8_rejected(self):
        code, out, _ = run_main(b'{"dtcs": ["\xff\xfe"]}')
        self.assertEqual((code, out), (2, ""))

    def test_utf8_bom_rejected_or_handled_without_crash(self):
        code, out, _ = run_main(b'\xef\xbb\xbf{"dtcs": []}')
        self.assertIn(code, (0, 2))
        if code == 2:
            self.assertEqual(out, "")

    def test_non_object_top_level(self):
        for bad in ("[]", '["P0301"]', "5", '"x"', "null", "true"):
            with self.subTest(bad=bad):
                code, out, err = run_main(bad)
                self.assertEqual((code, out), (2, ""))
                self.assertNotEqual(err, "")

    def test_duplicate_keys_rejected(self):
        code, out, _ = run_main('{"battery_voltage": 12.0, "battery_voltage": 13.0}')
        self.assertEqual((code, out), (2, ""))

    def test_deeply_nested_input_does_not_crash_with_traceback(self):
        code, out, err = run_main("[" * 100000)
        self.assertIn(code, (1, 2))
        self.assertEqual(out, "")
        self.assertNotIn("Traceback", err)

    def test_input_too_large(self):
        pad = "a" * 70000
        code, out, err = run_main(json.dumps({"dtcs": [], "note": pad}))
        self.assertEqual((code, out), (2, ""))
        self.assertNotIn(pad, err)


class NumericRejectionTests(unittest.TestCase):
    FIELDS = ("battery_voltage", "coolant_c", "engine_rpm")

    def test_boolean_rejected_where_number_expected(self):
        for field in self.FIELDS:
            for value in ("true", "false"):
                with self.subTest(field=field, value=value):
                    code, out, err = run_main('{"%s": %s}' % (field, value))
                    self.assertEqual((code, out), (2, ""))
                    self.assertIn(field, err)

    def test_non_numeric_types_rejected(self):
        for field in self.FIELDS:
            for value in ('"12.4"', "null", "[]", "{}", '"abc"'):
                with self.subTest(field=field, value=value):
                    code, out, _ = run_main('{"%s": %s}' % (field, value))
                    self.assertEqual((code, out), (2, ""))

    def test_nan_rejected(self):
        for field in self.FIELDS:
            for token in ("NaN", "-NaN"):
                with self.subTest(field=field, token=token):
                    code, out, _ = run_main('{"%s": %s}' % (field, token))
                    self.assertEqual((code, out), (2, ""))

    def test_infinity_token_rejected(self):
        for field in self.FIELDS:
            for token in ("Infinity", "-Infinity"):
                with self.subTest(field=field, token=token):
                    code, out, _ = run_main('{"%s": %s}' % (field, token))
                    self.assertEqual((code, out), (2, ""))

    def test_overflowing_literal_1e999_rejected(self):
        for field in self.FIELDS:
            for token in ("1e999", "-1e999"):
                with self.subTest(field=field, token=token):
                    code, out, _ = run_main('{"%s": %s}' % (field, token))
                    self.assertEqual((code, out), (2, ""))

    def test_huge_integer_does_not_crash(self):
        code, out, err = run_main('{"engine_rpm": 1%s}' % ("0" * 400))
        self.assertIn(code, (0, 2))
        self.assertNotIn("Traceback", err)
        if code == 2:
            self.assertEqual(out, "")


class RangeTests(unittest.TestCase):
    # (field, low, high, just_below, just_above)
    LIMITS = (
        ("battery_voltage", 8.0, 16.0, 7.99, 16.01),
        ("coolant_c", -40.0, 130.0, -40.1, 130.1),
        ("engine_rpm", 0, 8000, -1, 8001),
    )

    def test_boundaries_are_inclusive(self):
        for field, low, high, _, _ in self.LIMITS:
            for value in (low, high):
                with self.subTest(field=field, value=value):
                    report = ok_report(json.dumps({field: value}))
                    self.assertEqual(report["readings"][field]["state"], "ok")
                    self.assertEqual(report["warnings"], [])
                    self.assertEqual(report["status"], "ok")

    def test_values_outside_range_warn_but_are_not_errors(self):
        for field, _, _, below, above in self.LIMITS:
            for value in (below, above):
                with self.subTest(field=field, value=value):
                    report = ok_report(json.dumps({field: value}))
                    self.assertEqual(report["status"], "warnings")
                    self.assertEqual(report["readings"][field]["state"], "out_of_range")
                    self.assertEqual(report["readings"][field]["value"], value)
                    warned = [w for w in report["warnings"] if w["path"] == field]
                    self.assertEqual(len(warned), 1)
                    self.assertEqual(warned[0]["code"], "out_of_range")

    def test_range_warning_message_offers_no_diagnosis(self):
        report = ok_report('{"battery_voltage": 2.0}')
        text = " ".join(w["message"] for w in report["warnings"]).lower()
        for word in ("faulty", "replace", "failed", "bad battery", "alternator", "repair"):
            self.assertNotIn(word, text)

    def test_integer_and_float_forms_accepted(self):
        report = ok_report('{"engine_rpm": 850.5, "coolant_c": 90, "battery_voltage": 12}')
        self.assertEqual(report["status"], "ok")


class OutputShapeTests(unittest.TestCase):
    def test_stdout_is_exactly_one_json_line_and_stderr_empty(self):
        code, out, err = run_main(json.dumps(VALID))
        self.assertEqual(code, 0)
        self.assertEqual(err, "")
        self.assertTrue(out.endswith("\n"))
        self.assertEqual(out.count("\n"), 1)
        self.assertIsInstance(json.loads(out), dict)

    def test_output_has_no_invented_fields(self):
        report = ok_report(json.dumps(VALID))
        keys = {k.lower() for k in all_keys(report)}
        self.assertFalse(keys & FORBIDDEN_KEYS, keys & FORBIDDEN_KEYS)

    def test_output_has_no_invented_fields_even_with_warnings(self):
        payload = dict(VALID, battery_voltage=3.0, vin="FICTIONAL123", customer="Nobody")
        report = ok_report(json.dumps(payload))
        keys = {k.lower() for k in all_keys(report)}
        self.assertFalse(keys & FORBIDDEN_KEYS, keys & FORBIDDEN_KEYS)

    def test_unknown_keys_not_echoed(self):
        payload = {"dtcs": [], "secret_note": "ZEBRA-MARKER-42", "vin": "FICTIONALVIN0001"}
        code, out, _ = run_main(json.dumps(payload))
        self.assertEqual(code, 0)
        self.assertNotIn("ZEBRA-MARKER-42", out)
        self.assertNotIn("FICTIONALVIN0001", out)
        report = json.loads(out)
        self.assertIn("unknown_key", [w["code"] for w in report["warnings"]])

    def test_unknown_key_names_never_echoed_and_count_is_correct(self):
        payload = {"dtcs": [], "MARKERKEY77": 1, "OTHERKEY88": "x", "battery_voltage": 12.0}
        code, out, err = run_main(json.dumps(payload))
        self.assertEqual(code, 0)
        self.assertEqual(err, "")
        for name in ("MARKERKEY77", "OTHERKEY88"):
            self.assertNotIn(name, out)
        unknown = [w for w in json.loads(out)["warnings"] if w["code"] == "unknown_key"]
        self.assertEqual(len(unknown), 1)
        self.assertEqual(unknown[0]["path"], "$")
        self.assertEqual(unknown[0]["message"], "2 unknown key(s) ignored")

    def test_single_unknown_key_count_message(self):
        report = ok_report('{"MARKERKEY77": 1}')
        unknown = [w for w in report["warnings"] if w["code"] == "unknown_key"]
        self.assertEqual([w["message"] for w in unknown], ["1 unknown key(s) ignored"])

    def test_unknown_key_names_not_in_stderr_on_invalid_input(self):
        code, out, err = run_main('{"MARKERKEY77": 1, "dtcs": ["bad"]}')
        self.assertEqual((code, out), (2, ""))
        self.assertNotIn("MARKERKEY77", err)

    def test_raw_values_never_in_stderr(self):
        marker = "ZEBRA-MARKER-42"
        cases = (
            {"dtcs": [marker]},
            {"battery_voltage": marker},
            {"dtcs": ["P0301"], "coolant_c": True, marker: 1, "engine_rpm": marker},
        )
        for payload in cases:
            with self.subTest(payload=payload):
                code, out, err = run_main(json.dumps(payload))
                self.assertEqual((code, out), (2, ""))
                self.assertNotIn(marker, err)

    def test_all_errors_reported_not_just_first(self):
        payload = {"battery_voltage": True, "coolant_c": "x", "dtcs": ["zzz"]}
        code, _, err = run_main(json.dumps(payload))
        self.assertEqual(code, 2)
        for path in ("battery_voltage", "coolant_c", "dtcs[0]"):
            self.assertIn(path, err)

    def test_output_is_ascii_only(self):
        code, out, _ = run_main(json.dumps({"dtcs": [], "café": 1}))
        self.assertEqual(code, 0)
        out.encode("ascii")


class CliSubprocessTests(unittest.TestCase):
    def test_cli_valid_input(self):
        proc = run_cli(json.dumps(VALID))
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stderr, b"")
        text = proc.stdout.decode("utf-8")
        self.assertEqual(text.count("\n"), 1)
        self.assertTrue(text.endswith("\n"))
        self.assertEqual(json.loads(text)["dtcs"], ["P0301", "U0100"])

    def test_cli_lowercase_dtc_normalised(self):
        proc = run_cli('{"dtcs": ["p0420"]}')
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout)["dtcs"], ["P0420"])

    def test_cli_nonzero_exit_for_malformed_json(self):
        proc = run_cli("{not json")
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b"")
        self.assertNotEqual(proc.stderr, b"")
        self.assertNotIn(b"Traceback", proc.stderr)

    def test_cli_nonzero_exit_for_invalid_dtc(self):
        proc = run_cli('{"dtcs": ["P03"]}')
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b"")
        self.assertNotIn(b"P03", proc.stderr.replace(b"dtcs[0]", b""))

    def test_cli_rejects_nan_infinity_and_overflow(self):
        for token in ("NaN", "Infinity", "-Infinity", "1e999"):
            with self.subTest(token=token):
                proc = run_cli('{"battery_voltage": %s}' % token)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, b"")

    def test_cli_rejects_boolean_reading(self):
        proc = run_cli('{"engine_rpm": true}')
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b"")

    def test_cli_empty_stdin_is_invalid(self):
        proc = run_cli(b"")
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b"")

    def test_cli_out_of_range_still_exits_zero(self):
        proc = run_cli('{"battery_voltage": 20}')
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout)["status"], "warnings")

    def test_cli_input_too_large(self):
        proc = run_cli(json.dumps({"x": "a" * 70000}))
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, b"")

    def test_cli_unknown_key_names_not_in_stdout_or_stderr(self):
        proc = run_cli('{"MARKERKEY77": 1}')
        self.assertEqual(proc.returncode, 0)
        self.assertNotIn(b"MARKERKEY77", proc.stdout)
        self.assertNotIn(b"MARKERKEY77", proc.stderr)

    def test_cli_closed_stdout_pipe_gives_internal_error_exit_1(self):
        env = dict(os.environ, PYTHONPATH="src", PYTHONDONTWRITEBYTECODE="1")
        proc = subprocess.Popen(
            [sys.executable, "-m", "jarvis_backend"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=PYTHON_DIR, env=env,
        )
        proc.stdout.close()  # reader gone before the program writes anything
        _, err = proc.communicate(json.dumps(VALID).encode("utf-8"), timeout=30)
        self.assertEqual(proc.returncode, 1)
        self.assertIn(b"internal error", err)
        self.assertNotIn(b"Traceback", err)

    def test_cli_writes_no_files(self):
        before = sorted(p.name for p in PYTHON_DIR.rglob("*") if "__pycache__" not in p.parts)
        run_cli(json.dumps(VALID))
        run_cli("{bad")
        after = sorted(p.name for p in PYTHON_DIR.rglob("*") if "__pycache__" not in p.parts)
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
