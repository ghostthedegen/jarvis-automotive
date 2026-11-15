"""Plain data types shared by the validator and the protocol layer."""

from dataclasses import dataclass
from enum import Enum


class Status(str, Enum):
    """Overall result of a valid snapshot."""

    OK = "ok"
    WARNINGS = "warnings"


class ReadingState(str, Enum):
    """What we can say about one numeric reading."""

    OK = "ok"
    OUT_OF_RANGE = "out_of_range"
    MISSING = "missing"


@dataclass(frozen=True)
class Issue:
    """One problem or warning. Never holds raw input values or key names."""

    code: str
    path: str
    message: str


@dataclass(frozen=True)
class Range:
    """Inclusive plausible range for a reading."""

    low: float
    high: float


@dataclass(frozen=True)
class Reading:
    """A numeric reading with its unit; value is None when missing."""

    value: float | int | None
    unit: str
    state: ReadingState


@dataclass(frozen=True)
class Report:
    """The full result written to stdout (after conversion to a dict)."""

    status: Status
    dtcs: tuple[str, ...] | None  # None means "not supplied"; () means clean scan
    readings: dict[str, Reading]
    missing: tuple[str, ...]
    warnings: tuple[Issue, ...]


class InvalidInput(Exception):
    """Raised when input is unusable; carries every problem found."""

    def __init__(self, issues: list[Issue] | tuple[Issue, ...]) -> None:
        super().__init__("invalid input")
        self.issues = tuple(issues)
