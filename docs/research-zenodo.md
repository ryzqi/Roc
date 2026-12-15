# Reviewed Zenodo publication

## Local preparation contract

The main process prepares an immutable review receipt from an approved export. Local preparation performs no network requests and stores no credentials. The separately authorized connector below handles remote operations.

The user selects 1–20 exact archive or public bundle paths and distinct upload names. Source tuples and case-insensitive upload names must be unique. Names are ASCII identifiers, bounded to 200 characters. Each file and the whole upload are limited to 512 MiB. The main process verifies the complete export, current source versions, scientific review and export approval, then streams the selected bytes through SHA256 and MD5. MD5 is the checksum used by Zenodo; SHA256 remains the local byte identity. Files are opened without following symlinks, read in 1 MiB blocks, and checked for size, modification time and digest changes.

The upload metadata explicitly declares publication type, title, description, publication date, open access, license ID, creators and version. The supported publication types are article, preprint and report. Public text uses the export layer's existing private-value rejection. No missing author, license or access choice is filled in.

`research.zenodo.prepare` requires the main IPC human sender for the exact project. Privacy, file licenses and authors each require an explicit true declaration. Wire requests cannot supply an actor or grant themselves authority. The receipt preserves the selected environment, exact request, main sender, upload bytes, export/source hashes and creation time.

`research_zenodo_preparations` stores receipts with project ownership and one immutable preparation per project/request ID. An identical retry returns the original receipt; a different request with that ID fails. Concurrent retries return one receipt. Historical reads remain available after a project is archived, while new preparation and current-source validation fail.

Readback checks the physical row identity, project, request ID, timestamp, exact selected file tuples and both receipt hashes. Hashes are calculated after schema normalization, so real export consumer field ordering cannot change the sealed identity. The export repository also verifies the physical export ID, project, request, artifact and status before a publication consumer can use it.

The four generated IPC methods are `getZenodoInputs`, `prepareZenodo`, `getZenodoPreparation` and `getZenodoPreparations`. History pages contain at most 20 receipts. Outputs expose public file identities and hashes; workspace and storage roots remain in the main process.

## Main-process remote connector

The local [transport](../src/main/plugins/research/zenodo-transport.ts) implements the protocol below; the external reference is the [Zenodo REST API](https://developers.zenodo.org/).

Production uses `https://zenodo.org/api/`; the sandbox uses `https://sandbox.zenodo.org/api/` and has separate accounts and tokens. Authentication uses a Bearer header. Draft writes need `deposit:write`; publication actions need `deposit:actions`. A draft create returns 201. Upload uses the returned bucket URL and the new files API, whose checksum is prefixed with `md5:`. A publish response of 202 represents acceptance, and requires a subsequent remote state query before public completion can be reported.

The connector does not rely on a server idempotency key. Unknown create or publish outcomes must be queried before any further mutation. The connector persists operation identity before a remote write, saves the remote ID and verified file checksums, and requires a separate human final publication decision bound to the local preparation and complete remote draft snapshot.

The transport accepts deposition states `inprogress`, `done`, and `error`, integer file sizes, and ISO modified timestamps with timezone offsets. Upload requires HTTP 200 and a receipt containing `key`, integer `size`, and an `md5:` checksum. Deposition reads require filename, integer filesize and raw MD5. Unsupported states, string sizes or mismatching receipts fail validation.

Tokens use the plugin's existing `context.secrets` facade backed by `SecretManager`; sandbox and production use separate encrypted keys. Credential status returns only `stored`. Save, clear, start, resume, final approve, publish, and cancel require the exact main human capability and project. Credentials are never returned, logged, placed in query parameters, persisted in operation receipts or forwarded through redirects. A response echoing the actual credential is rejected. Storage failures return a fixed safe error.

Transport requests reject redirects and bound response JSON to 4 MiB, with a per-attempt timeout of 30 seconds for ordinary requests and 180 seconds for uploads. Cancellation interrupts response reads and backoff. Shared admission governs each origin at 1 request/second and 300/hour, with 429 cooldown and a circuit breaker. The [transport](../src/main/plugins/research/zenodo-transport.ts) retries transient HTTP, network or timeout failures only for GET and replayable PUT bodies (absent, string or Blob), with an initial attempt plus up to three retries; admission may stop earlier. POST and streamed uploads are not automatically replayed. Unknown create, upload or publish outcomes still require reconciliation before another mutation.

`research_zenodo_operations` and append-only `research_zenodo_publication_approvals` store remote state and final approvals. Each preparation has at most one operation. Its UUID is persisted before create, with `urn:uuid:<UUID>` in public metadata as `isAlternateIdentifier`. Unknown creates are not resent: a user-requested scan reads up to ten pages of 100 depositions with `all_versions=1`. Only a complete scan with exactly one marker match may bind the remote ID, followed by a deposition read. Known reads require the exact ID, stable owner and operation marker.

Uploads use a verified private staged copy, created with 0700 directory and 0600 file permissions. One-MiB blocks check source size, SHA256, MD5 and modification time. The completed file is made readonly, opened readonly and unlinked before transmission. Current approval and source identities are checked again before sending. PUT supplies content length and octet-stream; both upload and subsequent deposition receipts must match. Unknown uploads query the deposition first; matching files are never uploaded again.

Complete public remote metadata and all files are sealed in the snapshot. Metadata or file drift preserves the new snapshot and requires review again. Independent final approval binds the preparation hash, full remote hash, revision and main actor. Exact approval replay returns the original immutable grant. Publish rechecks source approval and actual bytes, queries the remote review, rechecks local sources, and persists `publish_requested` before POST. Only `done` plus submitted, DOI, record ID and verified record URL establishes publication. A 202 alone or lost reply remains unknown; the same grant cannot resend publication after a requested, unknown or completed result.

Project archive/release and plugin shutdown cancel ongoing requests. Restart marks interrupted mutations unknown and performs no automatic network work. Physical row identity, nested hashes, project ownership, revisions and approval records are validated on reads; failed transactional writes roll back rather than producing a success receipt.

The eleven connector IPC methods are `saveZenodoCredential`, `clearZenodoCredential`, `getZenodoCredentialStatus`, `startZenodoOperation`, `getZenodoOperation`, `getZenodoOperations`, `refreshZenodoOperation`, `resumeZenodoOperation`, `approveZenodoPublication`, `publishZenodo` and `cancelZenodoOperation`.

## Existing export drawer consumer

The export inspector provides lazy reviewed Zenodo publishing inside the existing approved export receipt. It does not add a route or shell. The editor requires explicit files, upload names, environment, metadata, authors and three public-sharing declarations. Preview reads actual file hashes before preparation; any edit invalidates the preview. Lost preparation and publication replies retain the exact request. A preparation-scoped readonly operation lookup prevents reopening history from creating a second operation.

Full local and remote metadata, files, ownership, marker, hashes and DOI receipts remain visible before the independent publish approval. Draft protection, export switching and late-response isolation follow the [artifact inspector rules](research-artifact-inspector.md#人工编辑与异步状态). Credentials remain environment scoped and transient masked input; plaintext clears at dispatch and never enters a persisted retry. Archived projects retain history and prohibit write controls. Both histories page independently in groups of twenty. Cancel aborts the current transport and retains uncertain remote state; it does not withdraw a published record.

### Publication controls by state

The inspector identifies the sandbox or production environment and what will become public. Saving a local preparation, uploading, granting approval and publishing each require a separate action.

| Receipt | Available action | Effect |
| --- | --- | --- |
| Local preparation | Create draft and upload after checking credentials and existing operations | Sends the reviewed files and public marker to the selected environment. |
| `creating`, `uploading` | Cancel upload while this window owns the request | Stops transport. Any files received remotely may remain there. |
| `create_unknown`, `upload_unknown` | Query the remote state | Reconciles the marker or known draft before any further upload. |
| `draft` | Check the draft and upload missing files when the review has no error | Preserves matching files. Resolve reported differences first. |
| `ready` without a current grant | Review the complete snapshot, then save independent approval | Binds the local and remote hashes to the reviewed revision. |
| `ready` with a current grant | Publish using this approval | Rechecks both snapshots and the revision before one publication request. |
| `publish_requested`, `publish_unknown` | Query the remote state | Stopping the wait cannot withdraw a remote publication. |
| `remote_error` | Inspect the error and query the known remote ID when available | No automatic retry of a remote write. |
| `published` | View the verified record | DOI and record address stay visible. |

When the IPC reply to a remote write is lost, first read the persisted operation. If the remote outcome remains uncertain, query Zenodo. Replaying a lost approval reply uses the original approval request. Only the revision immediately following the approval can use that grant, even if a later revision restores the same hashes. Outside approval review, technical details hold the request IDs and full checksums. Copying the operation ID excludes the credential and metadata.

The [renderer tests](../tests/renderer/zenodo-publication.test.mjs) simulate an interrupted upload, a lost publish reply and cancellation after the provider completed the POST. The [service tests](../tests/unit/research-zenodo-publication.test.mjs) check approval revision and request counts.

## Validation boundary

Local connector tests use controlled remote responses and an isolated encryption port. They do not establish live native safeStorage plus live Zenodo acceptance. Environment requirements and authorization for live publication are described in the [development guide](development.md).
