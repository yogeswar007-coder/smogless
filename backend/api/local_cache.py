"""Share a local cache between the ingestion command and the HTTP server."""
import json
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from .cache import Cache, encode


class LocalCache(Cache):
    MAX_ROUTES = 256
    MAX_PLACES = 256

    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS documents (
                pk TEXT PRIMARY KEY, payload TEXT NOT NULL,
                expires INTEGER, published INTEGER
            )""")
            db.execute("CREATE INDEX IF NOT EXISTS by_expiry ON documents(expires)")

    def read(self, key):
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute("""SELECT payload FROM documents
                WHERE pk = ? AND (expires IS NULL OR expires > ?)""",
                (key, time.time())).fetchone()
        if row:
            return json.loads(row[0])

    def write(self, key, value, **attrs):
        payload = encode(value)
        if len(encode(dict(pk=key, payload=payload, **attrs))) > 390000:
            raise ValueError("Document exceeds storage limit")
        with closing(sqlite3.connect(self.path)) as db, db:
            # Serialize the old-value check and the write across processes.
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM documents WHERE expires <= ?", (time.time(),))
            old = db.execute("SELECT payload, published FROM documents WHERE pk = ?",
                             (key,)).fetchone()
            if old and key.startswith("SNAPSHOT#"):
                if old[0] != payload:
                    raise ValueError("Snapshot ID reused")
                return
            if old and "published" in attrs and old[1] >= attrs["published"]:
                return
            db.execute("INSERT OR REPLACE INTO documents VALUES (?, ?, ?, ?)",
                       (key, payload, attrs.get("expires"), attrs.get("published")))
            if key.startswith("ROUTE#"):
                db.execute("""DELETE FROM documents WHERE pk IN (
                    SELECT pk FROM documents WHERE pk GLOB 'ROUTE#*'
                    ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET ?
                )""", (self.MAX_ROUTES,))
            elif key.startswith("PLACE#"):
                db.execute("""DELETE FROM documents WHERE pk IN (
                    SELECT pk FROM documents WHERE pk GLOB 'PLACE#*'
                    ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET ?
                )""", (self.MAX_PLACES,))
