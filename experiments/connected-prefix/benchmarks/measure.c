#define _POSIX_C_SOURCE 200809L

#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "sqlite3.h"

static void check(sqlite3 *db, int rc){
  if( rc!=SQLITE_OK ){
    fprintf(stderr, "SQLite error %d: %s\n", rc, sqlite3_errmsg(db));
    exit(1);
  }
}

static int64_t now_ns(void){
  struct timespec t;
  if( clock_gettime(CLOCK_MONOTONIC, &t)!=0 ){
    perror("clock_gettime");
    exit(1);
  }
  return (int64_t)t.tv_sec*1000000000 + t.tv_nsec;
}

static uint64_t hash_bytes(uint64_t hash, const void *bytes, size_t n){
  const unsigned char *p = bytes;
  while( n-- ) hash = (hash ^ *p++) * UINT64_C(1099511628211);
  return hash;
}

static uint64_t hash_integer(uint64_t hash, uint64_t value){
  unsigned char bytes[8];
  int i;
  for(i=0; i<8; i++, value >>= 8) bytes[i] = value & 0xff;
  return hash_bytes(hash, bytes, sizeof(bytes));
}

/* Hash typed, length-delimited cells and aggregate the row hashes without
** depending on the order of an unordered SELECT. Repeated rows contribute
** repeatedly. Hashing and EXPLAIN run outside the timed trials. */
static void verify_result(sqlite3 *db, sqlite3_stmt *stmt){
  uint64_t sum = 0, xor = 0;
  int rc, rows = 0;
  int nCol = sqlite3_column_count(stmt);
  sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_VM_STEP, 1);
  while( (rc=sqlite3_step(stmt))==SQLITE_ROW ){
    uint64_t row = UINT64_C(14695981039346656037);
    int i;
    rows++;
    for(i=0; i<nCol; i++){
      int type = sqlite3_column_type(stmt, i);
      row = hash_integer(row, type);
      if( type==SQLITE_INTEGER ){
        row = hash_integer(row, sqlite3_column_int64(stmt, i));
      }else if( type==SQLITE_FLOAT ){
        double value = sqlite3_column_double(stmt, i);
        uint64_t bits;
        _Static_assert(sizeof(value)==sizeof(bits), "expected binary64 double");
        memcpy(&bits, &value, sizeof(bits));
        row = hash_integer(row, bits);
      }else if( type==SQLITE_TEXT || type==SQLITE_BLOB ){
        const void *bytes = type==SQLITE_TEXT
          ? (const void*)sqlite3_column_text(stmt, i)
          : sqlite3_column_blob(stmt, i);
        int n = sqlite3_column_bytes(stmt, i);
        row = hash_integer(row, n);
        row = hash_bytes(row, bytes, n);
      }
    }
    sum += row;
    xor ^= row;
  }
  if( rc!=SQLITE_DONE ) check(db, rc);
  printf("result\t%d\t%016" PRIx64 "%016" PRIx64 "\t%d\n", rows, sum, xor,
         sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_VM_STEP, 0));
  check(db, sqlite3_reset(stmt));
}

static char *read_sql(const char *path){
  FILE *file = fopen(path, "rb");
  long size;
  char *sql;
  if( file==NULL || fseek(file, 0, SEEK_END)!=0 ||
      (size=ftell(file))<0 || fseek(file, 0, SEEK_SET)!=0 ){
    perror(path);
    exit(1);
  }
  sql = malloc((size_t)size+1);
  if( sql==NULL || fread(sql, 1, size, file)!=(size_t)size ){
    fprintf(stderr, "Cannot read SQL from %s\n", path);
    exit(1);
  }
  sql[size] = 0;
  fclose(file);
  return sql;
}

int main(int argc, char **argv){
  sqlite3 *db = NULL;
  sqlite3_stmt *stmt = NULL, *eqp = NULL;
  char *sql, *eqpSql;
  int warmup, trials, prepBatch, execBatch, trial, i, rc;

  if( argc!=7 ){
    fprintf(stderr, "Usage: %s DATABASE SQL WARMUP TRIALS PREP_BATCH EXEC_BATCH\n", argv[0]);
    return 2;
  }
  warmup = atoi(argv[3]);
  trials = atoi(argv[4]);
  prepBatch = atoi(argv[5]);
  execBatch = atoi(argv[6]);
  if( warmup<1 || trials<1 || prepBatch<1 || execBatch<1 ) return 2;
  if( sqlite3_libversion_number()!=3054001 || sqlite3_compileoption_used("DEBUG") ||
      sqlite3_compileoption_used("ENABLE_WHERETRACE") ){
    fputs("Expected the pinned non-tracing SQLite 3.54.1 build\n", stderr);
    return 1;
  }
  sql = read_sql(argv[2]);
  check(db, sqlite3_open_v2(argv[1], &db, SQLITE_OPEN_READONLY, NULL));
  printf("sqlite\t%s\t%s\n", sqlite3_libversion(), sqlite3_sourceid());
  for(i=0; sqlite3_compileoption_get(i); i++){
    printf("option\t%s\n", sqlite3_compileoption_get(i));
  }
  check(db, sqlite3_prepare_v3(db, sql, -1, 0, &stmt, NULL));
  if( stmt==NULL || !sqlite3_stmt_readonly(stmt) ){
    fputs("Expected a read-only query\n", stderr);
    return 1;
  }
  eqpSql = sqlite3_mprintf("EXPLAIN QUERY PLAN %s", sql);
  if( eqpSql==NULL ) return 1;
  check(db, sqlite3_prepare_v3(db, eqpSql, -1, 0, &eqp, NULL));
  sqlite3_free(eqpSql);
  while( (rc=sqlite3_step(eqp))==SQLITE_ROW ){
    printf("eqp\t%s\n", sqlite3_column_text(eqp, 3));
  }
  if( rc!=SQLITE_DONE ) check(db, rc);
  check(db, sqlite3_finalize(eqp));

  for(trial=-warmup; trial<trials; trial++){
    int64_t elapsed = 0;
    for(i=0; i<prepBatch; i++){
      sqlite3_stmt *prepared = NULL;
      int64_t start = now_ns();
      rc = sqlite3_prepare_v3(db, sql, -1, 0, &prepared, NULL);
      elapsed += now_ns() - start;
      check(db, rc);
      check(db, sqlite3_finalize(prepared));
    }
    if( trial>=0 ) printf("prepare_ns\t%.3f\n", (double)elapsed/prepBatch);
  }
  for(trial=-warmup; trial<trials; trial++){
    int64_t elapsed = 0;
    for(i=0; i<execBatch; i++){
      int64_t start = now_ns();
      while( (rc=sqlite3_step(stmt))==SQLITE_ROW ){}
      elapsed += now_ns() - start;
      if( rc!=SQLITE_DONE ) check(db, rc);
      check(db, sqlite3_reset(stmt));
    }
    if( trial>=0 ) printf("execute_ns\t%.3f\n", (double)elapsed/execBatch);
  }
  verify_result(db, stmt);
  check(db, sqlite3_finalize(stmt));
  check(db, sqlite3_close(db));
  free(sql);
  return 0;
}
