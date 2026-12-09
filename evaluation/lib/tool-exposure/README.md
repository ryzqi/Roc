# Production tool inventory

This module maintains the current production registration and exposure baseline.
The separate [tool-exposure benchmark](../../tasks/tool-exposure/README.md)
defines strategy comparisons and their evidence requirements.

From the repository root:

```sh
node scripts/generate-tool-inventory.mjs
node scripts/generate-tool-inventory.mjs --check
node --test tests/unit/tool-inventory.test.mjs
```

The CLI always targets `evaluation/reports/tool-inventory.json`, including when
called from another directory. `--check` does not write and exits 1 for a missing
or stale baseline. Unknown arguments exit 2.

Programmatic entry points:

```js
import { generateToolInventory, serializeInventory } from './inventory.mjs';
const report = await generateToolInventory();
const json = serializeInventory(report);
```

`generateToolInventory(api?)` optionally accepts the disposable runtime returned
by `loadInventoryRuntime()` for tests. Dispose that runtime after use. The normal
entry point handles cleanup. Private `createExecutorTools` and builder policy/spec
functions receive exports only in an esbuild temporary bundle; production exports
and files are unchanged.

## Evidence and boundaries

- Implementations come from production research, executor and context factories,
  real framework middleware and actual ToolNode registration. Research factories
  are compared to declarations before manifest filtering. Counts are derived from
  the resulting arrays. Registered counts are unique names across the declared
  fixtures, not a sum of repeated registrations in different agents.
- Authorization comes from the real manifest compiler and execution scope.
  The report preserves its full contracts: canonical identity, provenance, risk,
  effect, scopes and approval policy. It adds no domain or permission taxonomy.
- Main registration is read from `buildDeepAgent(...).agent.graph.nodes.tools`.
  Each production subagent spec is compiled with installed `createSubAgent` and
  inspected the same way. The report identifies this reconstruction explicitly:
  provider cache/repair and skills middleware have no additional tools for these
  fixtures. Permissions remain separate from registration; read-only child
  filesystem permissions can coexist with registered mutation schemas.
- Model exposure is sampled by the real exposure middleware followed by the
  existing usage middleware's `visibleTools` observation. It does not invoke a
  model, execute tools, freeze a database revision or connect to services. The
  builder's revision sink only permits construction; the compiled manifest hash
  is retained. Each query fixture starts with a fresh exposure policy. Per-agent
  `modelVisible` and counts refer to the first query (`greeting`); `rounds` contains
  all query-specific observations. Catalog `modelVisibleIn` is their union.
- The matrix covers every schema mode and production declarative child, project
  presence, background workflows, shell adapter/allowlist availability, trusted
  host, self configuration and MCP selection. It is a bounded fixture matrix,
  not an exhaustive cross product or a snapshot of a user's enabled services.
- MCP discovery input comes from `fixtures.mjs`. The production contract compiler,
  real adapter and run-harness name binding process it. The `.invalid`
  URL is never contacted. Disabled, unselected and missing servers remain separate
  scenarios. A missing allowlist is rejected by the manifest schema and recorded
  under `rejectedScenarios`, never reported as zero available tools.
- Native framework tools excluded by Roc appear in `disabledFramework` outside
  the registered implementation count. Async or compiled subagents remain outside
  this Run manifest inventory. Their absence is not reported as zero tools.
- `stageWorkers` independently inspects all production research stage role
  profiles, capabilities, schemas and actual ToolNode registration. It uses a
  synthetic frozen search plan and checks that the real factory matches each
  role's capability declarations. Stage authorization and effect identity remain
  separate from chat Run manifests. Construction executes no tool, opens no
  database and makes no model or network call; live stage effects, checkpoint
  recovery and scientific-review child execution are not measured.

The JSON has stable key order, real schema hashes and installed package versions;
it contains no generation timestamp, temporary path or random revision ID.
Integrity checks reject duplicate definitions and registrations, missing factories,
undeclared implementations, manifest collisions and unauthorized registrations.

## Read existing per-call exposure

No new ledger is introduced. Production `RunUsageObserver` already persists model
envelopes in `agent_calls.envelope_json`. Export rows from an existing run:

```sql
SELECT run_id, call_id, kind, envelope_json
FROM agent_calls
WHERE run_id = ? AND kind = 'model'
ORDER BY created_at, call_id;
```

Pass each row to `extractModelExposure(row)` from `ledger-exposure.mjs`. It keeps
call identity, names and schema hashes, and derives count from `visibleTools`.
An absent field means unobserved (`count: null`); an observed empty array means
zero. Non-model rows are ignored and malformed envelopes fail explicitly. This
helper neither reads a live database nor writes any state. Actual run calls can
be concurrent; SQL order alone does not identify a child execution path.
