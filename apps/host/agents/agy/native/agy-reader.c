// Read exactly one AGY catalog or approval list from descriptors pinned by the caller.
// fd 3 = database, fd 4 = WAL (only with "wal"). No filesystem names enter SQLite.
// SQLite builds its private WAL index in memory under exclusive locking. Locks below are
// virtual: the caller MUST discard results if the set of files or their stamps changed.
#define _POSIX_C_SOURCE 200809L
#define _FILE_OFFSET_BITS 64
#include <sqlite3.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct { int fd; sqlite3_int64 size; } Input;
typedef struct {
  Input db, wal;
  sqlite3_int64 budget;
} Reader;
typedef struct {
  sqlite3_file base;
  Input input;
  Reader *reader;
} File;

static int pin(Input *input, int fd) {
  struct stat st;
  if ((fcntl(fd, F_GETFL) & O_ACCMODE) != O_RDONLY || fstat(fd, &st) || !S_ISREG(st.st_mode)) return 0;
  input->fd = fd;
  input->size = st.st_size;
  return 1;
}

static int read_at(sqlite3_file *raw, void *ptr, int amount, sqlite3_int64 offset) {
  File *file = (File *)raw;
  if (offset < 0 || amount < 0 || amount > file->reader->budget) return SQLITE_IOERR_READ;
  file->reader->budget -= amount;
  unsigned char *p = ptr;
  while (amount > 0) {
    sqlite3_int64 left = file->input.size - offset;
    if (left <= 0) {
      memset(p, 0, (size_t)amount);
      return SQLITE_IOERR_SHORT_READ;
    }
    ssize_t n = pread(file->input.fd, p, (size_t)(left < amount ? left : amount), offset);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return SQLITE_IOERR_READ;
    p += n;
    amount -= (int)n;
    offset += n;
  }
  return SQLITE_OK;
}

static int size_of(sqlite3_file *f, sqlite3_int64 *n) { *n = ((File *)f)->input.size; return SQLITE_OK; }
static int release(sqlite3_file *f) { f->pMethods = NULL; return SQLITE_OK; }
static int lock_private(sqlite3_file *f, int mode) { (void)f; (void)mode; return SQLITE_OK; }
static int no_owner(sqlite3_file *f, int *held) { (void)f; *held = 0; return SQLITE_OK; }
static int sector(sqlite3_file *f) { (void)f; return 4096; }
static int flags(sqlite3_file *f) { (void)f; return 0; }
static int control(sqlite3_file *f, int op, void *p) { (void)f; (void)op; (void)p; return SQLITE_NOTFOUND; }
static int no_write(sqlite3_file *f, const void *p, int n, sqlite3_int64 at) {
  (void)f; (void)p; (void)n; (void)at; return SQLITE_READONLY;
}
static int no_resize(sqlite3_file *f, sqlite3_int64 n) { (void)f; (void)n; return SQLITE_READONLY; }
static int no_sync(sqlite3_file *f, int mode) { (void)f; (void)mode; return SQLITE_READONLY; }
static const sqlite3_io_methods methods = {
  .iVersion = 1, .xClose = release, .xRead = read_at, .xWrite = no_write,
  .xTruncate = no_resize, .xSync = no_sync, .xFileSize = size_of,
  .xLock = lock_private, .xUnlock = lock_private, .xCheckReservedLock = no_owner,
  .xFileControl = control, .xSectorSize = sector, .xDeviceCharacteristics = flags
};
static int open_input(sqlite3_vfs *v, const char *name, sqlite3_file *raw, int mode, int *out) {
  File *f = (File *)raw;
  Reader *reader = v->pAppData;
  raw->pMethods = NULL;
  if (name && !strcmp(name, "/agy") && (mode & SQLITE_OPEN_MAIN_DB)) f->input = reader->db;
  // A checkpointed database can remain in WAL mode after both sidecars disappear.
  // The virtual empty WAL returns only short reads, never an open on the host.
  else if (name && !strcmp(name, "/agy-wal") && (mode & SQLITE_OPEN_WAL)) f->input = reader->wal;
  else return SQLITE_CANTOPEN;
  f->reader = reader;
  raw->pMethods = &methods;
  if (out) *out = SQLITE_OPEN_READONLY;
  return SQLITE_OK;
}
static int no_delete(sqlite3_vfs *v, const char *name, int sync) {
  (void)v; (void)name; (void)sync; return SQLITE_READONLY;
}
static int exists(sqlite3_vfs *v, const char *name, int mode, int *out) {
  Reader *reader = v->pAppData;
  *out = mode != SQLITE_ACCESS_READWRITE && (!strcmp(name, "/agy") ||
    (!strcmp(name, "/agy-wal") && reader->wal.fd == 4 && reader->wal.size > 0));
  return SQLITE_OK;
}
static int fullpath(sqlite3_vfs *v, const char *name, int n, char *out) {
  (void)v;
  if (strcmp(name, "/agy") || n < 5) return SQLITE_CANTOPEN;
  memcpy(out, "/agy", 5);
  return SQLITE_OK;
}

static sqlite3_stmt *query(sqlite3 *db, const char *sql) {
  sqlite3_stmt *stmt = NULL;
  return sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK ? stmt : NULL;
}
static int valid_idx(sqlite3_stmt *stmt) {
  if (sqlite3_column_type(stmt, 0) != SQLITE_INTEGER) return 0;
  sqlite3_int64 x = sqlite3_column_int64(stmt, 0);
  return x >= 0 && x <= 9007199254740991LL;
}

static int catalog(sqlite3 *db) {
  // idx is the rowid in AGY. Its small status index already holds both requested fields.
  sqlite3_stmt *stmt = query(db, "SELECT idx,status FROM steps INDEXED BY idx_steps_status ORDER BY idx LIMIT 1000001");
  if (!stmt) stmt = query(db, "SELECT idx,status FROM steps ORDER BY idx LIMIT 1000001");
  if (!stmt) return 0;
  sqlite3_int64 last = -1;
  int stopped = 0, n = 0, rc;
  printf("{\"indices\":[");
  while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
    if (++n > 1000000 || !valid_idx(stmt)) break;
    sqlite3_int64 idx = sqlite3_column_int64(stmt, 0);
    if (idx <= last) break;
    printf("%s%lld", n == 1 ? "" : ",", (long long)idx);
    last = idx;
    stopped = sqlite3_column_type(stmt, 1) == SQLITE_INTEGER && sqlite3_column_int64(stmt, 1) == 6;
  }
  sqlite3_finalize(stmt);
  if (rc != SQLITE_DONE) return 0;
  if (n && !stopped) {
    stmt = query(db, "SELECT 1 FROM pragma_table_info('steps') WHERE name='step_type'");
    if (!stmt) return 0;
    rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    if (rc == SQLITE_ROW) {
      stmt = query(db, "SELECT step_type FROM steps WHERE idx=?");
      if (!stmt) return 0;
      sqlite3_bind_int64(stmt, 1, last);
      rc = sqlite3_step(stmt);
      stopped = rc == SQLITE_ROW && sqlite3_column_type(stmt, 0) == SQLITE_INTEGER && sqlite3_column_int64(stmt, 0) == 17;
      sqlite3_finalize(stmt);
      if (rc != SQLITE_ROW) return 0;
    } else if (rc != SQLITE_DONE) return 0;
  }
  if (stopped) printf("],\"stopped\":%lld}\n", (long long)last);
  else puts("],\"stopped\":null}");
  return 1;
}

static int pending(sqlite3 *db) {
  sqlite3_stmt *stmt = query(db, "SELECT idx,step_payload FROM steps INDEXED BY idx_steps_status WHERE status=9 AND step_type=132 LIMIT 8");
  if (!stmt) stmt = query(db, "SELECT idx,step_payload FROM steps WHERE status=9 AND step_type=132 LIMIT 8");
  if (!stmt) return 0;
  int n = 0, rc, budget = 4 * 1024 * 1024;
  putchar('[');
  while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
    if (!valid_idx(stmt)) break;
    int blob = sqlite3_column_type(stmt, 1) == SQLITE_BLOB;
    int len = blob ? sqlite3_column_bytes(stmt, 1) : 0;
    if (len > budget) break;
    budget -= len;
    const unsigned char *bytes = blob ? sqlite3_column_blob(stmt, 1) : NULL;
    if ((len && !bytes) || sqlite3_errcode(db) == SQLITE_NOMEM) break;
    printf("%s{\"idx\":%lld,\"payload\":\"", n++ ? "," : "", (long long)sqlite3_column_int64(stmt, 0));
    for (int i = 0; i < len; i++) printf("%02x", (unsigned)bytes[i]);
    printf("\"}");
  }
  sqlite3_finalize(stmt);
  if (rc != SQLITE_DONE) return 0;
  puts("]");
  return 1;
}

int main(int argc, char **argv) {
  Reader reader = { .budget = 512LL * 1024 * 1024 };
  if (argc != 3 || (strcmp(argv[1], "catalog") && strcmp(argv[1], "pending")) ||
      (strcmp(argv[2], "wal") && strcmp(argv[2], "main")) || !pin(&reader.db, 3) ||
      (!strcmp(argv[2], "wal") && !pin(&reader.wal, 4))) return 2;
  sqlite3_vfs *system = sqlite3_vfs_find(NULL);
  if (!system) return 3;
  sqlite3_vfs vfs = {
    .iVersion = 1, .szOsFile = sizeof(File), .mxPathname = 128, .zName = "agy-read", .pAppData = &reader,
    .xOpen = open_input, .xDelete = no_delete, .xAccess = exists, .xFullPathname = fullpath,
    .xRandomness = system->xRandomness, .xSleep = system->xSleep, .xCurrentTime = system->xCurrentTime
  };
  if (sqlite3_vfs_register(&vfs, 0) != SQLITE_OK) return 3;
  sqlite3 *db = NULL;
  int ok = sqlite3_open_v2("/agy", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_PRIVATECACHE, vfs.zName) == SQLITE_OK;
  if (ok) {
    sqlite3_limit(db, SQLITE_LIMIT_LENGTH, 16 * 1024 * 1024);
    ok = sqlite3_exec(db, "PRAGMA locking_mode=EXCLUSIVE; PRAGMA trusted_schema=OFF;"
      "PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN", NULL, NULL, NULL) == SQLITE_OK;
  }
  if (ok) {
    sqlite3_stmt *stmt = query(db, "SELECT 1 FROM pragma_table_list WHERE schema='main' AND name='steps' AND type='table'");
    ok = stmt && sqlite3_step(stmt) == SQLITE_ROW;
    sqlite3_finalize(stmt);
  }
  if (ok) ok = !strcmp(argv[1], "catalog") ? catalog(db) : pending(db);
  sqlite3_close(db);
  sqlite3_vfs_unregister(&vfs);
  return ok && fflush(stdout) == 0 ? 0 : 1;
}
