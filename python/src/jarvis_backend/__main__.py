"""Command line entry: python -m jarvis_backend < in.json > out.json"""

import sys

from . import service
from .diagnostics import validate_snapshot
from .models import InvalidInput
from .protocol import (
    EXIT_INTERNAL,
    EXIT_INVALID,
    EXIT_OK,
    decode_json_object,
    format_error_lines,
    format_stdout,
    read_stdin_bytes,
)


USAGE = "usage: python -m jarvis_backend [--serve]"


def main(stdin=None, stdout=None, stderr=None, argv=None) -> int:
    """Pick a mode from argv; streams are injectable so tests need no real stdin."""
    argv = [] if argv is None else list(argv)  # None = one-shot; only the entry point reads sys.argv
    if argv == ["--serve"]:
        return _run_service(stdin, stdout)
    if argv:
        _write_usage(stderr)
        return EXIT_INVALID
    return _run_once(stdin, stdout, stderr)


def _write_usage(stderr) -> None:
    """Print the fixed usage line; never echo the unknown arguments."""
    stderr = stderr if stderr is not None else sys.stderr
    try:
        stderr.write(USAGE + "\n")
    except (OSError, ValueError, AttributeError):
        pass


def _run_service(stdin, stdout) -> int:
    """Long-running mode; uses binary streams so lines are size-capped bytes."""
    code = service.serve(stdin, stdout)
    if code != 0:
        _silence_real_stdout()  # broken pipe: avoid a second error at interpreter exit
    return code


def _run_once(stdin, stdout, stderr) -> int:
    """Original one-shot behaviour: one snapshot in, one report out."""
    stdin = stdin if stdin is not None else sys.stdin.buffer
    stdout = stdout if stdout is not None else sys.stdout
    stderr = stderr if stderr is not None else sys.stderr
    try:
        report = validate_snapshot(decode_json_object(read_stdin_bytes(stdin)))
        output = format_stdout(report)
    except InvalidInput as problem:
        # stdout stays empty on invalid input; details go to stderr.
        stderr.write("\n".join(format_error_lines(problem.issues)) + "\n")
        return EXIT_INVALID
    except Exception:  # noqa: BLE001 - deliberately generic: never leak input
        stderr.write("internal error\n")
        return EXIT_INTERNAL
    return _write_output(output, stdout, stderr)


def _silence_real_stdout() -> None:
    """Stop Python printing a second error when it flushes stdout at exit."""
    if sys.stdout is not None and sys.stdout is sys.__stdout__:
        sys.stdout = None


def _write_output(output: str, stdout, stderr) -> int:
    """Write the report; a closed pipe or bad stream must not show a traceback."""
    try:
        stdout.write(output)
        stdout.flush()
    except (OSError, ValueError, AttributeError):  # closed pipe/stream, or no stdout
        _silence_real_stdout()
        try:
            stderr.write("internal error\n")
        except (OSError, ValueError):
            pass  # nothing more we can do
        return EXIT_INTERNAL
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main(argv=sys.argv[1:]))
