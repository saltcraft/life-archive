"""Export only a freshly generated fictional archive to stdout as UTF-8 JSON."""
import base64
from contextlib import closing
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


def export(root):
    from . import db, fixture_seed
    if root.parent != db.DATA:
        raise ValueError("isolated seed workspace required")
    fixture_seed.seed(root)
    with closing(db.connect(root)) as con:
        data = {table: db.rows(con, f"SELECT * FROM {table} ORDER BY rowid") for table in db.TABLES}
        for table in ("sources", "entries", "photos", "ai_responses", "photo_sets"):
            if con.execute(f"SELECT 1 FROM {table} WHERE dataset_scope <> 'fixture'").fetchone():
                raise ValueError("fixture scope")
        for photo in data["photos"]:
            path = db.local(root / photo.pop("derived_rel_path"))
            if path.parent != root / "assets" or path.suffix != ".svg":
                raise ValueError("fixture image")
            photo["url"] = "data:image/svg+xml;base64," + base64.b64encode(path.read_bytes()).decode("ascii")
        for reply in data["ai_responses"]:
            reply["blocks"] = json.loads(reply.pop("blocks_json"))
        return data


if __name__ == "__main__":
    with TemporaryDirectory(prefix="portable-seed-") as directory:
        area = Path(directory).resolve()
        os.environ["LIFE_ARCHIVE_DATA_DIR"] = str(area)
        from . import db
        data = export(area / "fixture")
    seed = db.encoded(data)
    if sys.argv[1:] == ["--build-input"]:
        # A defaulted schema column must not orphan existing browser archives.
        for entry in data["entries"]:
            if entry["date_precision"] == "exact":
                del entry["date_precision"]
        seed = db.encoded(dict(seed=seed.decode(), version=db.digest(db.encoded(data))[:16]))
    sys.stdout.buffer.write(seed)
