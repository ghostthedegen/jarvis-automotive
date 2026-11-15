"""Pure validation of a snapshot dictionary. No input/output happens here."""

import math
import re

from .models import Issue, InvalidInput, Range, Reading, ReadingState, Report, Status

MAX_DTCS = 64

# Same strict shape as the TypeScript parser: letter (either case), 0-3, then 3 hex digits.
DTC_PATTERN = re.compile(r"[PCBUpcbu][0-3][0-9A-Fa-f]{3}")

# Plausible ranges (inclusive). Outside is only a warning, never a diagnosis.
READING_RANGES: dict[str, Range] = {
    "battery_voltage": Range(8.0, 16.0),
    "coolant_c": Range(-40.0, 130.0),
    "engine_rpm": Range(0, 8000),
}
READING_UNITS: dict[str, str] = {
    "battery_voltage": "V",
    "coolant_c": "C",
    "engine_rpm": "rpm",
}
KNOWN_KEYS = ("dtcs", *READING_RANGES)


def normalise_dtc(raw: object, path: str) -> str:
    """Return the upper-case DTC, or raise InvalidInput without echoing raw."""
    if isinstance(raw, str):
        text = raw.strip()
        if DTC_PATTERN.fullmatch(text):
            return text.upper()
    # Never repair a bad code: a guessed code could mislead a technician.
    raise InvalidInput([Issue("invalid_dtc", path, "not a valid DTC code")])


def parse_dtcs(raw: object) -> tuple[tuple[str, ...], list[Issue]]:
    """Validate the dtcs list; return codes (de-duplicated) and warnings."""
    if not isinstance(raw, list):
        raise InvalidInput([Issue("wrong_type", "dtcs", "dtcs must be a list")])
    if len(raw) > MAX_DTCS:
        raise InvalidInput([Issue("too_many_dtcs", "dtcs", f"at most {MAX_DTCS} codes")])
    return _collect_dtcs(raw)


def _collect_dtcs(raw: list) -> tuple[tuple[str, ...], list[Issue]]:
    """Normalise every entry, gathering all errors before raising."""
    codes: list[str] = []
    errors: list[Issue] = []
    warnings: list[Issue] = []
    for index, item in enumerate(raw):
        path = f"dtcs[{index}]"
        try:
            code = normalise_dtc(item, path)
        except InvalidInput as problem:
            errors.extend(problem.issues)
            continue
        if code in codes:
            warnings.append(Issue("duplicate_dtc", path, "duplicate code ignored"))
        else:
            codes.append(code)
    if errors:
        raise InvalidInput(errors)
    return tuple(codes), warnings


def parse_number(raw: object, path: str) -> float | int:
    """Accept a finite int or float; reject everything else."""
    # bool is a subclass of int in Python, so it must be rejected first.
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise InvalidInput([Issue("wrong_type", path, "must be a number")])
    try:
        finite = math.isfinite(raw)
    except OverflowError:  # an integer too large to convert to float
        finite = False
    if not finite:
        raise InvalidInput([Issue("not_finite", path, "must be a finite number")])
    return raw


def check_range(name: str, value: float | int) -> Reading:
    """Build a Reading, marking it out_of_range if outside the plausible range."""
    limits = READING_RANGES[name]
    inside = limits.low <= value <= limits.high
    state = ReadingState.OK if inside else ReadingState.OUT_OF_RANGE
    return Reading(value, READING_UNITS[name], state)


def find_unknown_keys(data: dict) -> list[Issue]:
    """Warn once with a count; key names are private, so never echoed."""
    count = sum(1 for key in data if key not in KNOWN_KEYS)
    if count == 0:
        return []
    return [Issue("unknown_key", "$", f"{count} unknown key(s) ignored")]


def _range_warning(name: str) -> Issue:
    """Neutral message: no cause, no repair advice."""
    limits = READING_RANGES[name]
    text = f"value outside plausible range {limits.low}..{limits.high}; check the reading or unit"
    return Issue("out_of_range", name, text)


def _parse_readings(data: dict, errors: list[Issue], warnings: list[Issue]):
    """Parse the three numeric readings; missing ones get state 'missing'."""
    readings: dict[str, Reading] = {}
    for name in READING_RANGES:
        if name not in data:
            readings[name] = Reading(None, READING_UNITS[name], ReadingState.MISSING)
            continue
        try:
            readings[name] = check_range(name, parse_number(data[name], name))
        except InvalidInput as problem:
            errors.extend(problem.issues)
            continue
        if readings[name].state is ReadingState.OUT_OF_RANGE:
            warnings.append(_range_warning(name))
    return readings


def _parse_dtc_field(data: dict, errors: list[Issue], warnings: list[Issue]):
    """Parse dtcs if present; None means it was not supplied."""
    if "dtcs" not in data:
        return None
    try:
        codes, dtc_warnings = parse_dtcs(data["dtcs"])
    except InvalidInput as problem:
        errors.extend(problem.issues)
        return None
    warnings.extend(dtc_warnings)
    return codes


def validate_snapshot(data: dict) -> Report:
    """Validate a snapshot; raise InvalidInput listing ALL problems at once."""
    errors: list[Issue] = []
    warnings: list[Issue] = find_unknown_keys(data)
    dtcs = _parse_dtc_field(data, errors, warnings)
    readings = _parse_readings(data, errors, warnings)
    if errors:
        raise InvalidInput(errors)
    missing = tuple(name for name in KNOWN_KEYS if name not in data)
    status = Status.WARNINGS if warnings else Status.OK
    return Report(status, dtcs, readings, missing, tuple(warnings))
