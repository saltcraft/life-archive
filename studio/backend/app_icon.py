"""Render the approved transparent book artwork at desktop and favicon sizes."""
from functools import lru_cache
from io import BytesIO
from uuid import uuid4

from PIL import Image

from . import db

SIZES = (16, 24, 32, 48, 64, 128, 256)
SOURCE = db.PROJECT / "studio/assets/app_icon.png"


def book():
    with Image.open(SOURCE) as image:
        return image.convert("RGBA")


@lru_cache(maxsize=1)
def ico_bytes():
    out = BytesIO()
    source = book()
    frames = [source.resize((n, n), Image.Resampling.LANCZOS) for n in SIZES]
    frames[-1].save(out, format="ICO", sizes=[f.size for f in frames], append_images=frames[:-1])
    return out.getvalue()


@lru_cache(maxsize=1)
def png_bytes():
    out = BytesIO()
    book().resize((64, 64), Image.Resampling.LANCZOS).save(out, format="PNG")
    return out.getvalue()


def default_path():
    return db.DATA / "app_profile" / "LifeArchive.ico"


def write_icon(path=None):
    if path is None:
        path = default_path()
    path = db.local(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = ico_bytes()
    if path.exists() and path.read_bytes() == data:
        return path
    temp = db.local(path.with_name(uuid4().hex + ".tmp"))
    try:
        temp.write_bytes(data)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    return path
