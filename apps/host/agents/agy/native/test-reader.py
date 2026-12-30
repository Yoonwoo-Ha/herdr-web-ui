"""Run python3 test-reader.py /path/to/agy-reader. Only disposable, local SQLite files."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

exe = sys.argv[1]


def run(path, op="catalog", *, wal=True, expect=True):
    # The shell's only purpose here is to pin descriptors 3 and 4 for the child.
    command = 'exec 3<"$1"'
    if wal:
        command += ' 4<"$1-wal"'
    command += '; shift; exec "$@"'
    result = subprocess.run(
        ["/bin/sh", "-c", command, "test", path, exe, op, "wal" if wal else "main"],
        capture_output=True, timeout=15,
    )
    if not expect:
        assert result.returncode > 0
        return
    assert result.returncode == 0, (op, wal, result.returncode, result.stderr)
    return json.loads(result.stdout)


def stamps(root):
    return {entry.name: (entry.stat().st_size, entry.stat().st_mtime_ns, entry.stat().st_ctime_ns)
            for entry in Path(root).iterdir()}


with tempfile.TemporaryDirectory() as root:
    path = Path(root) / "catalog.db"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, status INTEGER, step_type INTEGER, step_payload BLOB);
        CREATE INDEX idx_steps_status ON steps(status);
        INSERT INTO steps VALUES(0,2,1,NULL);
    """)
    assert run(path, wal=False) == dict(indices=[0], stopped=None)
    db.executescript("""
        PRAGMA journal_mode=WAL;
        PRAGMA wal_autocheckpoint=0;
        INSERT INTO steps VALUES(2,9,132,x'00FEFC');
        INSERT INTO steps VALUES(3,2,17,NULL);
    """)
    before = stamps(root)
    assert run(path, wal=False) == dict(indices=[0], stopped=None)
    assert run(path) == dict(indices=[0, 2, 3], stopped=3)
    assert run(path, op="pending") == [dict(idx=2, payload="00fefc")]
    assert stamps(root) == before
    db.execute("DELETE FROM steps WHERE idx>=2")
    assert run(path) == dict(indices=[0, 2, 3], stopped=3)
    db.commit()
    assert run(path) == dict(indices=[0], stopped=None)
    db.executescript("INSERT INTO steps VALUES (1,6,2,NULL); PRAGMA wal_checkpoint(TRUNCATE);")
    assert run(path) == dict(indices=[0, 1], stopped=1)
    db.close()
    before = stamps(root)
    assert run(path, wal=False) == dict(indices=[0, 1], stopped=1)
    assert stamps(root) == before

    # AGY's older schema lacks both step_type and a covering index. Include WAL-only schema and rows.
    path = Path(root) / "legacy.db"
    db = sqlite3.connect(path)
    db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, status INTEGER);
        WITH RECURSIVE numbers(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM numbers WHERE n<100001)
        INSERT INTO steps SELECT n,3 FROM numbers;
    """)
    assert run(path) == dict(indices=list(range(100002)), stopped=None)
    db.executescript("INSERT INTO steps VALUES(-1,3);")
    run(path, expect=False)
    db.executescript("DROP TABLE steps; CREATE VIEW steps AS SELECT 1 AS idx, 3 AS status;")
    run(path, expect=False)
    db.close()

    # Use a real large database. The unrelated payload must not consume the pager's read budget.
    path = Path(root) / "large.db"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, status INTEGER, step_type INTEGER, step_payload BLOB);
        CREATE INDEX idx_steps_status ON steps(status);
        CREATE TABLE payloads (body BLOB);
        INSERT INTO payloads VALUES (zeroblob(268435456));
        PRAGMA journal_mode=WAL;
        PRAGMA wal_autocheckpoint=0;
        INSERT INTO steps VALUES(1,3,1,NULL);
    """)
    assert path.stat().st_size > 256 * 1024 * 1024
    before = stamps(root)
    assert run(path) == dict(indices=[1], stopped=None)
    assert stamps(root) == before
    db.close()
    print("WAL, checkpoint, read-only, legacy, large database and invalid schema checks passed")
