"""Long-running service mode: one JSON request per line in, one response per line out.

Rules that keep it safe: fixed error messages only (never input, exception text
or tracebacks), one request at a time, and lines are size-capped while reading.
"""

import json
import sys
from typing import Any, BinaryIO, Callable

from . import __version__
from .diagnostics import validate_snapshot
from .models import InvalidInput
from .protocol import decode_json_object, report_to_dict

MAX_LINE_BYTES = 65536  # including the trailing newline
PROTOCOL_VERSION = 1
METHODS = ("health", "validate_snapshot", "shutdown")
REQUEST_KEYS = {"id", "method", "params"}

# One fixed message per error code, so nothing from the input can leak out.
MESSAGES = {
    "invalid_json": "request line is not valid JSON",
    "request_too_large": "request line is too large",
    "invalid_request": "request is not a valid request object",
    "unknown_method": "method is not supported",
    "invalid_params": "params are not a valid snapshot",
    "internal_error": "internal error",
}


def read_request_line(stream: BinaryIO) -> tuple[str, bytes]:
    """Read one line as ("line"|"oversized"|"eof", bytes) without buffering a huge line."""
    chunk = stream.readline(MAX_LINE_BYTES + 1)  # one extra byte reveals "too long"
    if not chunk:
        return "eof", b""
    if len(chunk) <= MAX_LINE_BYTES:
        return "line", chunk  # may lack "\n" if the stream ended mid-line
    _drain_rest_of_line(stream, chunk)
    return "oversized", b""


def _drain_rest_of_line(stream: BinaryIO, chunk: bytes) -> None:
    """Throw away the remainder of a too-long line, a chunk at a time."""
    while not chunk.endswith(b"\n"):
        chunk = stream.readline(MAX_LINE_BYTES)
        if not chunk:
            return  # EOF; the caller sees it on the next read


def error_response(id_: str | None, code: str, issues: list[dict] | None = None) -> dict:
    """Build a failure response with the fixed message for this code."""
    error: dict[str, Any] = {"code": code, "message": MESSAGES[code]}
    if issues is not None:
        error["issues"] = issues
    return {"id": id_, "ok": False, "error": error}


def ok_response(id_: str, result: dict) -> dict:
    """Build a success response."""
    return {"id": id_, "ok": True, "result": result}


def _valid_id(value: object) -> str | None:
    """Return the id if it is a 1..64 char string, else None (so it is never echoed)."""
    if isinstance(value, str) and 1 <= len(value) <= 64:
        return value
    return None


def parse_request(raw: bytes) -> tuple[dict | None, dict | None]:
    """Turn one raw line into (request, None) or (None, error_response)."""
    try:
        data = decode_json_object(raw.rstrip(b"\r\n"))
    except InvalidInput as problem:
        # A valid JSON non-object is a bad request; everything else is bad JSON.
        code = "invalid_request" if problem.issues[0].code == "not_object" else "invalid_json"
        return None, error_response(None, code)
    id_ = _valid_id(data.get("id"))
    method = data.get("method")
    params = data.get("params", {})
    if (id_ is None or not isinstance(method, str)
            or not isinstance(params, dict) or not set(data) <= REQUEST_KEYS):
        return None, error_response(id_, "invalid_request")
    return {"id": id_, "method": method, "params": params}, None


def _health(_params: dict) -> tuple[dict, bool]:
    """Report that the service is alive."""
    v = sys.version_info
    return {
        "status": "ok",
        "service": "jarvis_backend",
        "version": __version__,
        "protocol": PROTOCOL_VERSION,
        "python": f"{v.major}.{v.minor}.{v.micro}",
        "max_line_bytes": MAX_LINE_BYTES,
    }, False


def _validate(params: dict) -> tuple[dict, bool]:
    """Validate a snapshot; InvalidInput is handled by dispatch."""
    return report_to_dict(validate_snapshot(params)), False


def _shutdown(_params: dict) -> tuple[dict, bool]:
    """Ask the loop to stop after replying."""
    return {"status": "shutting_down"}, True


HANDLERS: dict[str, Callable[[dict], tuple[dict, bool]]] = {
    "health": _health,
    "validate_snapshot": _validate,
    "shutdown": _shutdown,
}


def dispatch(request: dict) -> tuple[dict, bool]:
    """Run one parsed request; returns (response, stop)."""
    id_ = request["id"]
    handler = HANDLERS.get(request["method"])
    if handler is None:
        return error_response(id_, "unknown_method"), False
    try:
        result, stop = handler(request["params"])
    except InvalidInput as problem:
        issues = [{"code": i.code, "path": i.path, "message": i.message} for i in problem.issues]
        return error_response(id_, "invalid_params", issues), False
    except Exception:  # noqa: BLE001 - deliberately generic: never leak details
        return error_response(id_, "internal_error"), False
    return ok_response(id_, result), stop


def _handle_line(kind: str, raw: bytes) -> tuple[dict, bool]:
    """Turn one read result into a response; never raises."""
    if kind == "oversized":
        return error_response(None, "request_too_large"), False
    try:
        request, failure = parse_request(raw)
        if failure is not None:
            return failure, False
        return dispatch(request)
    except Exception:  # noqa: BLE001 - keep the service alive
        return error_response(None, "internal_error"), False


def _send(stdout: BinaryIO, response: dict) -> None:
    """Write one compact ASCII JSON line and flush."""
    text = json.dumps(response, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    stdout.write(text.encode("ascii") + b"\n")
    stdout.flush()


def serve(stdin: BinaryIO | None = None, stdout: BinaryIO | None = None, stderr=None) -> int:
    """Answer requests until EOF (exit 0), shutdown (exit 0) or a broken stdout (exit 1)."""
    stdin = stdin if stdin is not None else sys.stdin.buffer
    stdout = stdout if stdout is not None else sys.stdout.buffer
    while True:
        try:
            kind, raw = read_request_line(stdin)
        except (OSError, ValueError):
            return 1
        if kind == "eof":
            return 0
        response, stop = _handle_line(kind, raw)
        try:
            _send(stdout, response)
        except (OSError, ValueError, AttributeError):
            return 1  # the reader went away; nothing useful to say
        except Exception:  # noqa: BLE001 - e.g. unserialisable result; stay alive
            try:
                _send(stdout, error_response(None, "internal_error"))
            except (OSError, ValueError, AttributeError):
                return 1
            continue
        if stop:
            return 0
