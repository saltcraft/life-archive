"""Local reading preferences shared by the two workspace capabilities."""
import json
import os
from uuid import uuid4

from . import db


DEFAULTS = {"font": 0, "resume": True, "theme": "light"}
THEMES = ("light", "dark", "system")


class Invalid(ValueError):
    """An existing preference file cannot be decoded or validated."""


class Unavailable(OSError):
    """An existing preference file cannot be read."""


def validate(p):
    if (not isinstance(p, dict) or p.keys() != DEFAULTS.keys()
            or type(p["font"]) is not int or not 0 <= p["font"] <= 3
            or type(p["resume"]) is not bool or p["theme"] not in THEMES):
        raise ValueError("reading preferences")
    return p


def read(root):
    path = db.prefs_path(root)
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return DEFAULTS.copy()
    except OSError as exc:
        raise Unavailable("reading preferences") from exc
    try:
        stored = json.loads(raw)
        if not isinstance(stored, dict):
            raise ValueError("reading preferences")
        stored.pop("stage_motion", None)
        stored.pop("book_breath", None)
        # Only the legacy format could omit individual options.
        return validate(stored if "theme" in stored else {**DEFAULTS, **stored})
    except (ValueError, RecursionError) as exc:
        raise Invalid("reading preferences") from exc


def first_theme(root):
    try:
        return read(root)["theme"]
    except (Invalid, Unavailable):
        return "light"


def write(root, p):
    validate(p)
    read(root)  # Never replace a damaged file, even from an already open tab.
    path = db.prefs_path(root)
    path.parent.mkdir(exist_ok=True,parents=True)
    temp = db.local(path.with_name("prefs-"+uuid4().hex+".tmp"))
    try:
        with temp.open("xb") as f:
            f.write(db.encoded(p))
            f.flush()
            os.fsync(f.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    return p
