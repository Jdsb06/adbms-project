# Verification record

The original six Python tests passed before editing the optimizer. The
original Playwright checks passed on the baseline viewer before extending it.
On the final source, the Python suite ran 17 tests with zero failures.
The extended Playwright suite passed in Chrome with offline mode verified
by zero HTTP requests. The Playwright dependency was installed in a temporary
directory. Chrome required an approved local run because its crashpad socket
failed with `setsockopt: Operation not permitted` in the default sandbox.

```bash
python3 -m unittest discover -s tests -v
NODE_PATH=/tmp/adbms-viewer-deps/node_modules \
  VIEWER_FIGURE_DIR=/tmp/adbms-prefix-figures node tests/viewer_smoke.cjs
```

Both configurations produced byte-identical CLI output for the 29,952-row
region chain, two-row SF1 Q8 and one-row synthetic fact query. The matched
optimized libraries also returned identical typed result digests. The
original database and debug executable hashes match the baseline manifest.

## SQLite devtest

Run from the repository root after building the modified trace shell.
The inherited build option was present in the upstream runner's child
build commands, including the sanitizer builds.

```bash
make -C build/connected-prefix/modified-trace \
  'OPTS=-DSQLITE_EXPERIMENT_CONNECTED_PREFIX' 'TSTRNNR_OPTS=--jobs 6' devtest
```

The first run used four jobs in the default sandbox. It completed 10 builds,
54 fuzz jobs and 2,580 Tcl jobs. The 18 failing jobs were
`All-Debug fuzzcheck-asan` jobs with
`LeakSanitizer has encountered a fatal error` and the ptrace diagnostic.
The approved local rerun used six jobs on the same source and feature
flags, with the sanitizer configuration left enabled.

```text
bld(10/10) fuzz(54/54) tcl(2580/2580)
0 errors out of 979196 tests in 04:49
SQLite 2026-10-16 14:45:20 555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e
```

The detailed upstream runner log is under
`build/connected-prefix/modified-trace/testrunner.log`. The
[GDB capture](../debugger/join3.txt) is recorded separately.
