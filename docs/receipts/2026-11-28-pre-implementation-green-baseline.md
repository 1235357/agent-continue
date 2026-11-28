# Pre-implementation green baseline (Windows host, frozen HEAD `4d74d6d`)

Purpose: pin the observed pass counts *before* the v3.5.1 pause-tree edits, so the
post-implementation diff is measured against real output rather than memory.

Host: Windows 10.0.26300, Node v24.22.1, shell Git Bash.

Commands and verbatim summary lines:

```
node --test native/desktop-commander/lifecycle.test.mjs
ℹ tests 47
ℹ pass 47
ℹ fail 0
ℹ duration_ms 14208.7198

node --test native/desktop-commander/windows-admin-owner.test.mjs
ℹ tests 38
ℹ pass 38
ℹ fail 0
ℹ duration_ms 8824.414

node --test native/desktop-commander/tunnel-supervision.test.mjs
ℹ tests 19
ℹ pass 19
ℹ fail 0
ℹ duration_ms 7876.5226
```

Both suites were run in sequence on commit `4d74d6d`; no code, fixture, or config
changes were made for or by these runs. `lifecycle.test.mjs` is the 47-test count
the R3.6/R3.7 §6 acceptance asserts.