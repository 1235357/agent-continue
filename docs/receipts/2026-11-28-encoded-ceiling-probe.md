# Receipt — `-EncodedCommand` C# source ceiling (2026-11-28)

Purpose: replace the estimated 12288 B ceiling used in
`docs/DESIGN-v3.5.1-PAUSE-TREE-TERMINATION-R3.6.md` §3.8 with a
measured value, before any C# is written (§10(3)).

## Method

The spawn script is the single template literal in
`native/desktop-commander/process-observation.mjs:37`. Measured with
Node on this host (v24.22.1, win32):

- extracted the template from the file, substituted `source` with the
  empty string, `pid` with `2147483647`, and the parent-filter ternary
  with `false`;
- fixed part = 446 UTF-16LE characters = 892 bytes;
- encoded fixed part = `4*ceil(892/3)` = **1192** base64 characters;
- solved `4*ceil((892 + 2*sourceBytes)/3) <= 32767` by binary search.

## Verbatim output

```
{
  "fixedChars": 446,
  "fixedBytes": 892,
  "encodedFixed": 1192,
  "maxSourceBytes": 11840,
  "encodedAtMax": 32764,
  "nextUp": 32768
}
```

## Findings

1. The true ceiling for the C# source is **11840 bytes** (UTF-16LE, so
   every ASCII byte of source costs 2; a CRLF costs 4). 11841 bytes
   encodes to 32768 characters and exceeds the 32767 `-EncodedCommand`
   limit.
2. R3.6 §3.8's 12288 B is 448 B too high. The guard must be
   `Buffer.byteLength(source) > 11840` (measured against the exact file
   that will be embedded, including its line endings), not 12288.
3. `windows-process-query.cs` is currently 5118 bytes, so the
   `Snapshot()` + `Settle()` additions may use at most **6722 bytes**
   before the split decision of §10(3) is forced (helper source file
   shipped alongside instead of embedded in the script).
4. The fixed part is stable: it contains no pid-length dependence beyond
   10 digits, and `false` is the longest of the two filter literals
   (`true` is 4 chars). Using `ProcessId` in a future variant would only
   shorten it.

## Limits

Measured on this host and Node version. The ceiling depends only on the
fixed prelude and the UTF-16LE encoding, not on PowerShell version; the
32767-character limit is the documented Windows command-line limit.