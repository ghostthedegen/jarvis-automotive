# jarvis-backend (Python proof of concept)

A small, isolated backend that reads one vehicle snapshot as JSON on stdin,
validates it, and writes one JSON report on stdout. It is not wired into the
Electron app and uses only the Python 3.12+ standard library.

This is not a diagnosis tool. It never names causes or repairs; out-of-range
readings only produce a neutral warning.

## Usage

    cd python
    echo '{"dtcs":["p0301","P0171"],"battery_voltage":12.4,"coolant_c":90,"engine_rpm":800}' \
      | PYTHONPATH=src python3 -m jarvis_backend

Output is a single line: `schema_version`, `status` (`ok` or `warnings`),
`dtcs` (null when not supplied, `[]` for a stated clean scan), `readings`,
`missing` and `warnings`.

## Input rules

- At most 65536 bytes, strict UTF-8, a JSON object with unique keys.
- `dtcs`: list of up to 64 strings like `P0301` (trimmed, upper-cased, duplicates removed).
- `battery_voltage` (V), `coolant_c` (C), `engine_rpm` (rpm): finite numbers.
- Plausible ranges: 8.0..16.0, -40.0..130.0, 0..8000. Outside gives a warning.
- Unknown keys are ignored with one warning giving only a count (path `$`).

## Exit codes

- 0: valid input, JSON report on stdout.
- 2: invalid input, stdout empty, one `error: <code> at <path>: <message>` line per problem on stderr.
- 1: internal error, `internal error` on stderr.

Neither input values nor unknown key names are ever echoed. Nothing is written to disk.

## Service mode (development only)

    PYTHONPATH=src python3 -B -m jarvis_backend --serve

Reads one JSON request per line on stdin and writes one JSON response per line
on stdout (UTF-8, compact, ASCII-escaped). Requests are handled one at a time.
stderr stays empty in normal operation. Any other argument prints a usage line
and exits 2; with no arguments the one-shot mode above is unchanged.

Request: `{"id":"r1","method":"health"|"validate_snapshot"|"shutdown","params":{...}}`.
`id` is a string of 1..64 characters. `params` is optional for `health` and
`shutdown`; for `validate_snapshot` it is the snapshot itself. Extra top-level
keys are rejected.

Success: `{"id":"r1","ok":true,"result":{...}}`.
Failure: `{"id":"r1"|null,"ok":false,"error":{"code":"...","message":"...","issues":[...]}}`.
`id` is echoed only when it is a valid string, otherwise `null`. Messages are
fixed text per code and never contain input, exception text or tracebacks.
`issues` (a list of `code`, `path`, `message`) appears only for `invalid_params`.

Error codes: `invalid_json` (bad UTF-8/JSON, duplicate keys, NaN, blank line),
`request_too_large` (line over 65536 bytes including the newline; the rest of
the line is discarded and the service keeps going), `invalid_request`,
`unknown_method`, `invalid_params`, `internal_error`.

Methods: `health` returns status, service, version, protocol (1), python and
`max_line_bytes`; `validate_snapshot` returns the same report as one-shot mode;
`shutdown` replies `{"status":"shutting_down"}` and exits 0.

Exit codes: 0 on EOF or shutdown; 1 if stdout is broken (silently).

This is for development only. A bundled Windows worker is required before any
production use.
