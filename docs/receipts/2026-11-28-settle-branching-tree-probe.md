# Settle probe — branching tree (core-anchored)

Date: 2026-11-28
Host: Windows 10.0.26300, x64, Windows PowerShell 5.1, Node v24.22.1
Artifact: the 16,105 B `AcTreeSettle` prototype in
`C:\Users\zye12\AppData\Local\Temp\ac-settle-proto\settle.cs` (outside the repo; **not** the
R3.9 contract — see Limits)
Harness: `measure3.ps1` + `branch.js` (same directory)

## Purpose

R3.9 §8.3 records that no live tree with more than one branch had ever been walked. A branching
tree is the one shape where a closure BFS that is rooted at the wrong node can miss a whole
sibling subtree, which is the exact failure that leaves an orphan tunnel core alive after pause.
This probe builds a six-process branching tree and walks it.

## Tree

`branch.js` forks by role and appends `role:pid` to `tree.txt`:

```
root
├── a        (passed as corePid, with its own start ticks)
│   └── a1
└── b
    ├── b1
    └── b2
```

Observed pids on this run: `a=139484, a1=164772, b=182852, b1=145116, b2=167472, root=187380`.

## Command

```
powershell -NoProfile -ExecutionPolicy Bypass -File measure3.ps1
```

## Raw output

```
tree=a=139484,a1=164772,b=182852,b1=145116,b2=167472,root=187380
root=187380 core=139484
settle_ms=564
{"verdict":"dirty","reason":"root_present","anchor":"live","walked":2,"closure":[164772,139484],"killed":[164772,139484],"failed":[],"survivors":[],"rounds":3,"elapsedMs":555,"rootPresent":true,"rootChildPresent":true}
still_alive=b2=167472,b1=145116,b=182852,root=187380
```

Survivors were then removed with `taskkill /T /F`; a follow-up `Get-Process` check returned
nothing.

## Findings

1. **A core-only anchor cannot settle a branching tree.** The prototype's closure was
   `[a1, a]`; it killed both and never considered `root`, `b`, `b1`, or `b2`, which are outside
   the core's descendant set. Three confirmation rounds (555 ms) could not change that, and the
   verdict stayed `dirty/root_present`. On a launcher with two branches, this shape leaves 4 of
   6 processes alive on every pause.
2. **It fails closed.** The verdict was `dirty`, not `gone`, and `rootChildPresent` was `true`.
   So even the flawed closure never released a lease with a live owned process. The R3.8
   zero-kill bug (reporting `gone` from `!rootPresent` alone) is not present in this prototype.
3. **This is exactly why R3.9 §3.1 anchors at the union.** The design requires the closure BFS to
   start from `{live root} ∪ {live matching core}`, which would put `root`, `b`, `b1`, `b2` into
   the closure and kill all six. The probe confirms the union is load-bearing, not defensive
   decoration: the core-only variant is measurably wrong on a two-branch tree.
4. **`rootChildPresent` is computed correctly** while the root is alive and while it has a child,
   which is the check the R3.8 revision lacked. Here it is `true` both before and after the local
   kills, and the `dirty` verdict follows.
5. **Timing is consistent with the 1250 ms floor.** 2 kills + 3 confirmation snapshots took
   555 ms internal (564 ms including the harness). A budget of 1250 ms leaves ~700 ms of headroom
   for a tree several times this size, which is what §3.5 already claims.
6. **Field-label warning.** The prototype's `walked` is the closure size (2), not the `S0` row
   count. R3.9 §3.7 defines `walked` as `|S0|`. No conclusion about `walked` may be drawn from
   this output.

## Limits

- One host, one run, one shape (2 branches, depth 3, 6 processes). No deeper or wider tree, and no
  tree that changes shape during the walk.
- The prototype is **not** the R3.9 contract: it takes positional arguments (including a
  `rootExited` flag), has no JSON input, reports `anchor:"live"`/`anchor_open_denied`, and its
  `walked`/`reason` vocabulary differs. Only the closure-and-kill behaviour is transferable.
- The union-anchor path is **not** exercised here — the prototype does not implement it. R3.9
  acceptance item 2 must require a branching tree through the shipped wrapper, including a live
  root, before that claim is treated as verified.
- No drain, job, lifecycle, or lease interaction is involved. This is a process-tree probe only.
- `Get-Process` absence after 600 ms is the only liveness check used for the survivors; it is not
  a substitute for the confirmation-round logic in the contract.

## Post-freeze check: §6.3's repair-surface citation (2026-11-28, after commit `1d1acab`)

While the R3.9 reviewers were running, §6.3's parenthetical was checked against the product tree.
Recorded as an **erratum candidate**, not a contract change; the frozen R3.9 bytes and the
in-flight review inputs are unchanged.

Evidence (repo root, excluding `node_modules`, `.artifacts`, `dist`, `tests`, `*test*`):

- `installerStartArgs` occurs **only** in test files (`native/desktop-commander/tunnel.test.mjs`
  and artifact copies). It is not a product symbol.
- `repair` occurs **nowhere** in the extension sources (zero matches across `*.js`, `*.html`,
  `*.json` at the root).
- `setup-entry-release.js:3` — `export const SETUP_ENTRY_RELEASE = null;` — with the comment
  "A verified combined release projects its exact entry descriptor at packaging". So the
  one-click re-activation surface exists only in **packaged** builds, keyed on that descriptor.
- `native/bootstrap/bootstrap.mjs` does fail closed with `payload_invalid`; `bin.mjs` includes
  `payload_invalid` in its surfaced code set. Nothing in the extension sources references that
  code string directly.

Consequence: §6.3's operative claim (a `dirty`/`unconfirmed` stop keeps the lease, the device is
not connectable until the existing activation surface is re-run, and there is no terminal
instruction) stands. The parenthetical naming `installerStartArgs` / the extension's "repair"
action is inaccurate and should read "re-run the packaged setup entry (`SETUP_ENTRY_RELEASE`)"
in the next revision. Whether the packaged UI surfaces `payload_invalid` to a human was not
observed here; the packaged entry is `null` in a source checkout.

### Second finding: §6.4's upgrade path is unverified from this repository

`stageRuntime` verifies the new payload first (`bootstrap.mjs:248`) and only then creates the
install root (`:262`), so a **stale packaged payload** does fail `payload_invalid` exactly as
§6.4 says. But a **fresh** payload at an already-existing root stops at `destination_exists`
(`:262-263`); nothing in this repository removes or rotates that root, and no extension source
passes `--install-dir` (the flag exists only in `native/bootstrap/bin.mjs`). The component that
chooses the install directory — the packaged setup entry — is `SETUP_ENTRY_RELEASE` and is
`null` here by design. Therefore §6.4's "activation must regenerate the payload … routes the
user to the same repair action" cannot be confirmed or refuted from this repo. It does not
touch the termination contract, but it is a real evidence gap for the one-click upgrade
promise and should be either confirmed against a packaged build or softened in the next
revision.