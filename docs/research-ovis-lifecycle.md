# Ovis installation lifecycle

`OvisInstallationManager` owns the selected model generation in one Electron main
process. Its root and specification paths must be absolute and canonical. Every
instance for the same root shares mutation reservations, acquisition counts and
progress. A durable operation marker also excludes other main processes and
preserves an unresolved reservation after the owning host exits.

Installation downloads the pinned public Hugging Face MLX 4-bit model and wheels,
creates an offline private environment, and verifies the complete inventory.
It never downloads original BF16 weights or quantizes locally. The v2 receipt
records downloaded model provenance. It publishes `active.json` exclusively only
after the generation is complete. The selection pins parent and generation
filesystem identities, the managed interpreter path and complete model identity.
Existing selections are never replaced. A pre-publication cancellation removes
only the generation created by that attempt; a published selection remains
installed if cancellation arrives after the publication point. Unproven worker
exit failures retain their files and reservation for explicit diagnosis, including
failures wrapped in causes or aggregate errors.

Both library document parsing and project-directory indexing preserve the job's
input/output directory when process termination is unproven. Ordinary parse
failure and confirmed cancellation remove only the new job, preserving earlier
published artifacts and indexes. Lifecycle regressions cover unproven-exit codes
through nested causes/aggregate errors, cancellation and service shutdown:

```sh
node --test tests/unit/research-index-process-lifecycle.test.mjs \
  tests/unit/research-document-process-lifecycle.test.mjs \
  tests/unit/research-index-release.test.mjs \
  tests/unit/research-incremental-index.test.mjs \
  tests/unit/research-scientific-project-publication.test.mjs
```

These fixtures simulate unresolved-process errors to verify the consumers'
retention decisions.

PDF parsing through both entry points uses `DocumentParseCache` under
`<modelsRoot>/parse-cache/v1`. The key includes the actual source SHA-256, parser
and model identities, tier, device and normalized page selection. Concurrent
callers share one private source snapshot and worker; completed output is checked
by the isolated publication collector, sealed with an inventory, synced and
atomically published before enrichment or embedding starts. A downstream failure
or process restart can therefore reuse the parse. Each caller receives independent
files and an output-bound receipt, with its source bytes rechecked before delivery.

Cache hits verify the sealed receipt and every recorded file. Changed input or
configuration gets a different key; damaged completed output is rebuilt. Explicit
force parsing bypasses reuse. Cancellation of one caller does not cancel other
subscribers, while the last subscriber waits for proven worker exit. Incomplete
staging directories never count as completed parses. Existing artifacts from
before this cache was introduced are not adopted automatically, so the first
matching request after upgrade may still need to parse once.

Permanent library deletion records the source hashes in its durable cleanup
manifest before deleting database rows. It reserves those hashes, cancels and
drains their active cache users, then removes their completed variants and
interrupted staging trees. Failed cleanup retains the reservation and manifest
for retry; other source hashes remain untouched. Staging trees also hold a boot
reservation so cleanup after a host crash cannot erase files still used by an
orphan worker. A new OS boot proves that worker has exited. Removing a project
continues to preserve its library items.

```sh
node --test tests/unit/research-toolchain-parse-cache.test.mjs \
  tests/unit/research-ovis-shared-parse.test.mjs \
  tests/unit/literature-deletion.test.mjs
```

`installed()` indicates a selection exists. It does not claim the payload is
healthy or quality-qualified. `status()` validates the pinned receipt, selection
and top-level directory identities, returning the declared byte count and model
identity without reading model weights or runtime packages. Model settings and
derivation identity use this lightweight status; their `ready` flag means a
compatible installation is selected, not that every file has just been hashed.
`acquire()` reserves the generation before checking
all recorded bytes, interpreter and inference identities, then returns an
idempotent release function. Installation and removal refuse while any acquisition
or mutation is active. Parsing callers must retain the lease until the supervised
Worker exits. No Python or MLX process starts merely to inspect model state.

The Worker validates every runtime/model file before importing installed
executable packages. The current parser accepts that verification result directly
from the trusted bootstrap in the same Python process, avoiding a second identical
inventory pass in the parser. No command-line flag or environment variable can
skip verification. Standalone parsing performs its own full verification. The Worker
requires the verified-installation entry point; there is no older-parser fallback.
Current parser reports include `installationVerificationSeconds`, `loadSeconds` and
`firstInferenceSeconds`; the Worker validates and retains available timings in
the source artifact's `manifest.json` under `process.ovisTiming`, so cleanup of
temporary Worker files does not discard them. Reports may omit optional
metrics. Main-process acquisition remains an independent full
check before the Python interpreter starts.

Both inventory verifiers allow unrecorded regular files named `.DS_Store`, which
Finder creates when browsing an installed generation. They do not count these
files as installed payload or remove them. Directories, symlinks and other
unrecorded files remain invalid; `.DS_Store` entries already pinned by a receipt
retain their original integrity checks. Each generation keeps its pinned parser;
parser updates take effect on installation without rewriting existing receipts.

Explicit removal can delete a damaged generation, but refuses changed directory
identities, aliases and symlinks. It removes only the selected generation and its
selection, leaving the shared interpreter and other files intact. Interrupted
removal can be retried; an absent generation clears only its matching selection.
`ResearchProductionModels` registers this lifecycle as the application's complete
parser at `<modelsRoot>/ovisocr3`. It does not adopt the separate historical
qualification installation. Basic parsing uses the independent compact store.

The marker is an exclusively created empty file named with macOS's kernel boot
session UUID. Concurrent holders in the owning main process share it, and the
last confirmed release removes it after checking file and directory identities.
An unresolved marker from the current boot refuses inspection, acquisition,
installation and removal with `research_ovis_previous_operation_unresolved`.
Restarting Roc alone cannot clear it: a supervised Worker may outlive its host.
Restarting macOS changes the boot identity and proves those processes are gone;
the next operation removes only intact markers from earlier boots. Corrupt or
replaced markers are preserved and reported. Diagnostic directories are not
automatically deleted by this recovery step.

This is conservative crash recovery: even a host exit after the Worker ended but
before marker removal requires an OS restart. The marker does not depend on PID
reuse checks, and no recovery action kills a process found by an old PID. Normal
cancellation, verified process exit and ordinary failures release it immediately.
The read-only `OvisModelStore` used by qualification scripts does not own model
mutation; application lifecycle callers must use `OvisInstallationManager`.

Run the installation lifecycle and integrity checks from the repository root:

```sh
node --test tests/unit/research-ovis-installation-manager.test.mjs \
  tests/unit/research-ovis-installation.test.mjs \
  tests/unit/research-ovis-model-store.test.mjs \
  tests/unit/research-ovis-operation-reservation.test.mjs
```

The production functional harness and its model/interpreter/source inputs are
maintained under [source-boundary verification](research-ovis-source-contract.md#verification-entry-points).
That check exercises parsing and cleanup; it does not qualify model precision or
compare backends.

Durable reservation regressions cover real host `SIGKILL` and cross-process
exclusion, shared-holder release, nested failure retention, marker replacement and
simulated boot-change recovery. Boot-change recovery uses a controlled
boot-identity fixture; the host-kill case uses actual separate Node processes and
the actual macOS boot
UUID. Native supervision checks are available through
`node --test tests/integration/research-process-resources.test.mjs`.
