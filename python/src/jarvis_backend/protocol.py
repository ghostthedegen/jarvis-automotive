"""Turning bytes into a validated dict, and a Report into output text."""

import json
from typing import BinaryIO

from .models import InvalidInput, Issue, Report

MAX_INPUT_BYTES = 65536
EXIT_OK = 0
EXIT_INTERNAL = 1
EXIT_INVALID = 2


class _DuplicateKey(Exception):
    """Internal marker raised while parsing JSON objects."""


class _BadConstant(Exception):
    """Internal marker for NaN / Infinity literals."""


def _fail(code: str, path: str, message: str) -> InvalidInput:
    """Build a one-issue InvalidInput."""
    return InvalidInput([Issue(code, path, message)])


def read_stdin_bytes(stream: BinaryIO) -> bytes:
    """Read at most MAX_INPUT_BYTES; one extra byte tells us it was too long."""
    data = stream.read(MAX_INPUT_BYTES + 1)
    if len(data) > MAX_INPUT_BYTES:
        raise _fail("input_too_large", "$", f"input is larger than {MAX_INPUT_BYTES} bytes")
    return data


def _reject_constant(_name: str):
    """json.loads hook: refuse NaN, Infinity and -Infinity."""
    raise _BadConstant()


def _reject_duplicates(pairs: list[tuple[str, object]]) -> dict:
    """json.loads hook: refuse objects that repeat a key."""
    result: dict = {}
    for key, value in pairs:
        if key in result:
            raise _DuplicateKey()
        result[key] = value
    return result


def decode_json_object(raw: bytes) -> dict:
    """Decode strict UTF-8 JSON and require a top-level object."""
    try:
        text = raw.decode("utf-8")  # strict by default
    except UnicodeDecodeError:
        raise _fail("invalid_encoding", "$", "input is not valid UTF-8") from None
    try:
        data = json.loads(
            text,
            parse_constant=_reject_constant,
            object_pairs_hook=_reject_duplicates,
        )
    except _DuplicateKey:
        raise _fail("duplicate_key", "$", "an object repeats a key") from None
    except (ValueError, RecursionError, _BadConstant):
        raise _fail("invalid_json", "$", "input is not valid JSON") from None
    if not isinstance(data, dict):
        raise _fail("not_object", "$", "top level must be a JSON object")
    return data


def report_to_dict(report: Report) -> dict:
    """Convert a Report to plain JSON-ready types."""
    return {
        "schema_version": 1,
        "status": report.status.value,
        "dtcs": None if report.dtcs is None else list(report.dtcs),
        "readings": {
            name: {"value": r.value, "unit": r.unit, "state": r.state.value}
            for name, r in report.readings.items()
        },
        "missing": list(report.missing),
        "warnings": [
            {"code": w.code, "path": w.path, "message": w.message}
            for w in report.warnings
        ],
    }


def format_stdout(report: Report) -> str:
    """One compact JSON line, stable key order, ASCII only."""
    return json.dumps(report_to_dict(report), sort_keys=True, ensure_ascii=True) + "\n"


def format_error_lines(issues) -> list[str]:
    """One stderr line per problem; messages never contain raw values."""
    return [f"error: {i.code} at {i.path}: {i.message}" for i in issues]
