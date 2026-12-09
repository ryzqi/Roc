
CREATE TABLE "agent_call_observations" (
  run_id TEXT NOT NULL, call_id TEXT NOT NULL, started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0),
  status TEXT NOT NULL CHECK(status IN ('completed','failed')),
  PRIMARY KEY(run_id,call_id),
  FOREIGN KEY(run_id,call_id) REFERENCES "agent_calls"(run_id,call_id) ON DELETE CASCADE
);
CREATE TABLE "agent_calls" (
  run_id TEXT NOT NULL, call_id TEXT NOT NULL,
  execution_kind TEXT NOT NULL CHECK(execution_kind IN ('chat','stage')),
  task_id TEXT REFERENCES research_tasks(id),
  kind TEXT NOT NULL CHECK(kind IN ('model','tool','child')), input_hash TEXT NOT NULL,
  reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens >= 0),
  actual_tokens INTEGER CHECK(actual_tokens >= 0),
  state TEXT NOT NULL CHECK(state IN ('reserved','settled','unknown')),
  envelope_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(run_id,call_id)
);
CREATE TABLE agent_events (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id),
        FOREIGN KEY(run_id) REFERENCES agent_runs(id)
      );
CREATE TABLE agent_execution_approvals (
      approval_reference TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL CHECK(schema_version = 1),
      run_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      workspace_path TEXT NOT NULL,
      workspace_dev TEXT NOT NULL,
      workspace_ino TEXT NOT NULL,
      cwd TEXT NOT NULL,
      command_hash TEXT NOT NULL,
      resource_scope_hash TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('issued','consumed','revoked','expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
      FOREIGN KEY(thread_id) REFERENCES agent_threads(id) ON DELETE CASCADE
    );
CREATE TABLE agent_execution_grants (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL CHECK(schema_version = 1),
      run_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      subject TEXT NOT NULL,
      profile TEXT NOT NULL CHECK(profile IN ('isolated_read','isolated_write','trusted_host')),
      workspace_path TEXT NOT NULL,
      workspace_dev TEXT NOT NULL,
      workspace_ino TEXT NOT NULL,
      cwd TEXT NOT NULL,
      command_hash TEXT NOT NULL,
      resource_scope_hash TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      network_policy TEXT NOT NULL CHECK(network_policy IN ('deny','inherit')),
      max_duration_ms INTEGER NOT NULL CHECK(max_duration_ms > 0 AND max_duration_ms <= 120000),
      max_output_bytes INTEGER NOT NULL CHECK(max_output_bytes > 0 AND max_output_bytes <= 1048576),
      approval_reference TEXT,
      status TEXT NOT NULL CHECK(status IN ('issued','consumed','revoked','expired')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      revoked_at TEXT,
      FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
      FOREIGN KEY(thread_id) REFERENCES agent_threads(id) ON DELETE CASCADE,
      FOREIGN KEY(approval_reference) REFERENCES agent_execution_approvals(approval_reference)
    );
CREATE TABLE agent_execution_run_fences (
      run_id TEXT PRIMARY KEY,
      revoked_at TEXT NOT NULL,
      FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
    );
CREATE TABLE agent_harness_revisions (
  run_id TEXT PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  revision_hash TEXT NOT NULL,
  revision_json TEXT NOT NULL
);
CREATE TABLE agent_notification_metrics (
        code          TEXT PRIMARY KEY,
        failure_count INTEGER NOT NULL,
        updated_at    TEXT NOT NULL
      );
CREATE TABLE agent_outbox (
        sequence    INTEGER PRIMARY KEY AUTOINCREMENT,
        id          TEXT NOT NULL UNIQUE,
        event_type  TEXT NOT NULL CHECK(event_type IN ('run_completed','run_failed','run_cancelled','run_deleted')),
        run_id      TEXT NOT NULL,
        thread_id   TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );
CREATE TABLE agent_pending_interrupts (
        run_id       TEXT NOT NULL,
        thread_id    TEXT NOT NULL,
        interrupt_id TEXT NOT NULL,
        position     INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        PRIMARY KEY(run_id, interrupt_id),
        UNIQUE(run_id, position),
        FOREIGN KEY(run_id) REFERENCES agent_runs(id),
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id)
      );
CREATE TABLE "agent_pilot_runs" (
  run_id TEXT PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL, decision TEXT NOT NULL, disclosure TEXT NOT NULL,
  profile TEXT CHECK(profile IN ('read-only','low-side-effect')),
  bucket INTEGER NOT NULL CHECK(bucket >= 0 AND bucket < 100),
  state TEXT NOT NULL CHECK(state IN ('active','finished','cancelled')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE agent_research_dispatch_grants (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, project_id TEXT NOT NULL,
  request_hash TEXT NOT NULL, manifest_hash TEXT NOT NULL, state TEXT NOT NULL
    CHECK(state IN ('issued','consumed','expired','revoked')),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, tool_name TEXT NOT NULL DEFAULT 'research_run_stage'
  CHECK(tool_name IN ('research_run_stage','research_review_execute_query')),
  FOREIGN KEY(run_id) REFERENCES agent_runs(id)
);
CREATE TABLE agent_run_event_cursors (
        run_id        TEXT PRIMARY KEY,
        next_sequence INTEGER NOT NULL, retained_count INTEGER NOT NULL DEFAULT 0 CHECK(retained_count >= 0), retained_bytes INTEGER NOT NULL DEFAULT 0 CHECK(retained_bytes >= 0), pending_count INTEGER NOT NULL DEFAULT 0 CHECK(pending_count >= 0), pending_bytes INTEGER NOT NULL DEFAULT 0 CHECK(pending_bytes >= 0),
        FOREIGN KEY(run_id) REFERENCES agent_runs(id)
      );
CREATE TABLE agent_run_event_snapshot_pending (
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK(sequence >= 0),
        event_json TEXT NOT NULL,
        event_bytes INTEGER NOT NULL CHECK(event_bytes > 0),
        created_at TEXT NOT NULL,
        PRIMARY KEY(run_id, sequence)
      );
CREATE TABLE agent_run_event_snapshots (
        run_id TEXT PRIMARY KEY,
        through_sequence INTEGER NOT NULL CHECK(through_sequence >= 0),
        snapshot_json TEXT NOT NULL,
        snapshot_bytes INTEGER NOT NULL CHECK(snapshot_bytes >= 0),
        updated_at TEXT NOT NULL
      );
CREATE TABLE agent_run_events (
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        created_at TEXT NOT NULL, event_bytes INTEGER NOT NULL DEFAULT 0 CHECK(event_bytes >= 0),
        PRIMARY KEY (run_id, sequence)
      );
CREATE TABLE agent_run_inbox (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  consumed_at TEXT,
  UNIQUE(run_id, submission_id)
);
CREATE TABLE agent_run_leases (
        thread_id   TEXT PRIMARY KEY,
        run_id      TEXT NOT NULL UNIQUE,
        acquired_at TEXT NOT NULL,
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id),
        FOREIGN KEY(run_id) REFERENCES agent_runs(id)
      );
CREATE TABLE agent_run_telemetry (
        run_id         TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        telemetry_json TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        FOREIGN KEY(run_id) REFERENCES agent_runs(id)
      );
CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_number INTEGER NOT NULL,
        user_input TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        provider_id TEXT,
        model_id TEXT,
        enabled_capabilities_json TEXT NOT NULL,
        workspace_path TEXT,
        task_source TEXT,
        workflow_hint TEXT, snapshot_json TEXT, snapshot_version INTEGER, snapshot_error_code TEXT, state_version INTEGER NOT NULL DEFAULT 1, run_origin TEXT, dispatch_key TEXT,
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id)
      );
CREATE TABLE agent_task_contracts (
      run_id TEXT PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
      contract_json TEXT NOT NULL,
      report_json TEXT,
      handoff_json TEXT
    );
CREATE TABLE agent_thread_event_cursors (
        thread_id     TEXT PRIMARY KEY,
        next_sequence INTEGER NOT NULL,
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id)
      );
CREATE TABLE agent_threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('chat','plan','background')),
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT
      , research_project_id TEXT);
CREATE TABLE agent_tool_effect_reconciliations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  execution_path TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  evidence TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('applied','not_applied')),
  created_at TEXT NOT NULL
, operation_id TEXT, identity_version INTEGER NOT NULL DEFAULT 0 CHECK(identity_version >= 0), lease_generation INTEGER NOT NULL DEFAULT 0 CHECK(lease_generation >= 0), receipt_json TEXT, receipt_hash TEXT);
CREATE TABLE agent_tool_effect_results (
  operation_id TEXT PRIMARY KEY, receipt_json TEXT NOT NULL, receipt_hash TEXT NOT NULL
);
CREATE TABLE "agent_tool_effects" (
  run_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  execution_path TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  effect_class TEXT NOT NULL CHECK(effect_class IN ('external_call','host_execution','network_read','workspace_mutation','isolated_execution')),
  reconcile_strategy TEXT NOT NULL CHECK(reconcile_strategy IN ('retry_safe','manual_confirmation')),
  status TEXT NOT NULL CHECK(status IN ('reserved','in_progress','succeeded','failed_retryable','failed_final','unknown')),
  result_json TEXT, error_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  identity_version INTEGER NOT NULL DEFAULT 0 CHECK(identity_version >= 0),
  canonical_tool_identity TEXT, canonicalization_version TEXT, tool_version TEXT,
  operation_id TEXT, idempotency_key TEXT, attempt_id TEXT,
  lease_generation INTEGER NOT NULL DEFAULT 0 CHECK(lease_generation >= 0),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
  receipt_sequence INTEGER NOT NULL DEFAULT 0 CHECK(receipt_sequence >= 0),
  receipt_json TEXT, receipt_hash TEXT, expected_version TEXT, result_hash TEXT,
  PRIMARY KEY (run_id, execution_path, checkpoint_id, tool_call_id)
);
CREATE TABLE "agent_tool_progress" (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, fingerprint TEXT NOT NULL
);
CREATE TABLE context_artifacts (
        id             TEXT PRIMARY KEY,
        run_id         TEXT NOT NULL,
        thread_id      TEXT NOT NULL,
        kind           TEXT NOT NULL CHECK(kind IN ('tool_result','transcript','summary_index')),
        tool_call_id   TEXT,
        tool_name      TEXT,
        sha256         TEXT NOT NULL,
        original_chars INTEGER NOT NULL,
        preview        TEXT NOT NULL,
        content        TEXT NOT NULL,
        workspace_hash TEXT,
        created_at     TEXT NOT NULL
      );
CREATE TABLE langgraph_checkpoint_writes (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL,
        checkpoint_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        channel TEXT NOT NULL,
        value_type TEXT NOT NULL,
        value_blob BLOB NOT NULL,
        created_at TEXT NOT NULL, task_path TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
      );
CREATE TABLE langgraph_checkpoints (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL,
        checkpoint_id TEXT NOT NULL,
        parent_checkpoint_id TEXT,
        checkpoint_type TEXT NOT NULL,
        checkpoint_blob BLOB NOT NULL,
        metadata_type TEXT NOT NULL,
        metadata_blob BLOB NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
      );
CREATE TABLE research_task_dependencies (
  task_id TEXT NOT NULL REFERENCES research_tasks(id) ON DELETE CASCADE,
  prerequisite TEXT NOT NULL REFERENCES research_task_nodes(id),
  dependent TEXT NOT NULL REFERENCES research_task_nodes(id),
  PRIMARY KEY(prerequisite,dependent), CHECK(prerequisite != dependent)
);
CREATE TABLE research_task_event_cursors(task_id TEXT PRIMARY KEY REFERENCES research_tasks(id), next_sequence INTEGER NOT NULL);
CREATE TABLE research_task_event_deliveries (event_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL);
CREATE TABLE "research_task_events" (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES research_tasks(id), event_type TEXT NOT NULL,
  execution_kind TEXT, execution_id TEXT, call_id TEXT, state TEXT, reason TEXT, created_at TEXT NOT NULL,
  stream_sequence INTEGER, envelope_json TEXT
);
CREATE TABLE research_task_executions (
  kind TEXT NOT NULL, execution_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(kind, execution_id), FOREIGN KEY(task_id) REFERENCES research_tasks(id)
);
CREATE TABLE research_task_facts (
  task_id TEXT NOT NULL REFERENCES research_tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0), snapshot_json TEXT NOT NULL,
  PRIMARY KEY(task_id,revision)
);
CREATE TABLE research_task_graphs (
  task_id TEXT PRIMARY KEY REFERENCES research_tasks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 0)
);
CREATE TABLE research_task_nodes (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES research_tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL, execution_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, snapshot_json TEXT NOT NULL
);
CREATE TABLE research_tasks (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL
, status TEXT NOT NULL DEFAULT 'active'
  CHECK(status IN ('active','paused','waiting_approval','interrupted','completed','cancelled','failed')));
CREATE TABLE session_messages (
        id             TEXT PRIMARY KEY,
        thread_id      TEXT NOT NULL,
        role           TEXT NOT NULL CHECK(role IN ('user','assistant','tool','system')),
        content        TEXT NOT NULL,
        token_count    INTEGER,
        phase          TEXT NOT NULL DEFAULT 'visible' CHECK(phase IN ('visible','pre_compaction_flush')),
        workspace_hash TEXT,
        created_at     TEXT NOT NULL,
        FOREIGN KEY(thread_id) REFERENCES agent_threads(id)
      );
CREATE VIRTUAL TABLE session_messages_fts USING fts5(
        content,
        content='session_messages',
        content_rowid='rowid',
        tokenize='trigram'
      );
CREATE INDEX agent_research_dispatch_run ON agent_research_dispatch_grants(run_id, state);
CREATE INDEX idx_agent_calls_run_kind_state ON agent_calls(run_id,kind,state);
CREATE INDEX idx_agent_calls_task ON agent_calls(task_id,kind,state);
CREATE INDEX idx_agent_events_thread_created
        ON agent_events(thread_id, created_at DESC);
CREATE INDEX idx_agent_events_thread_run_sequence
        ON agent_events(thread_id, run_id, sequence ASC);
CREATE INDEX idx_agent_events_thread_sequence
        ON agent_events(thread_id, sequence);
CREATE UNIQUE INDEX idx_agent_events_thread_sequence_unique
        ON agent_events(thread_id, sequence);
CREATE UNIQUE INDEX idx_agent_execution_approvals_run_call_live
      ON agent_execution_approvals(run_id, tool_call_id) WHERE status IN ('issued','consumed');
CREATE INDEX idx_agent_execution_approvals_run_status
      ON agent_execution_approvals(run_id, status, expires_at);
CREATE INDEX idx_agent_execution_grants_expiry
      ON agent_execution_grants(status, expires_at);
CREATE UNIQUE INDEX idx_agent_execution_grants_run_call_live
      ON agent_execution_grants(run_id, tool_call_id) WHERE status IN ('issued','consumed');
CREATE INDEX idx_agent_execution_grants_run_status
      ON agent_execution_grants(run_id, status, expires_at);
CREATE INDEX idx_agent_outbox_run
        ON agent_outbox(run_id, sequence);
CREATE INDEX idx_agent_outbox_sequence
        ON agent_outbox(sequence);
CREATE INDEX idx_agent_pending_interrupts_thread
        ON agent_pending_interrupts(thread_id);
CREATE INDEX idx_agent_pilot_runs_created ON agent_pilot_runs(created_at DESC);
CREATE INDEX idx_agent_run_events_run_sequence
        ON agent_run_events(run_id, sequence);
CREATE UNIQUE INDEX idx_agent_runs_dispatch_key
        ON agent_runs(dispatch_key)
        WHERE dispatch_key IS NOT NULL;
CREATE UNIQUE INDEX idx_agent_runs_single_active ON agent_runs(thread_id)
WHERE status IN ('waiting_next_turn','dispatch_pending','running','recovering','waiting_user');
CREATE INDEX idx_agent_runs_thread_run_number
        ON agent_runs(thread_id, run_number DESC);
CREATE INDEX idx_agent_session_messages_thread_created
        ON session_messages(thread_id, created_at);
CREATE INDEX idx_agent_session_messages_workspace_created
        ON session_messages(workspace_hash, created_at);
CREATE INDEX idx_agent_threads_research_project
        ON agent_threads(research_project_id, updated_at DESC);
CREATE INDEX idx_agent_threads_updated
        ON agent_threads(updated_at DESC);
CREATE UNIQUE INDEX idx_agent_tool_effects_operation_id ON agent_tool_effects(operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX idx_agent_tool_effects_run_lease ON agent_tool_effects(run_id, status, lease_generation);
CREATE INDEX idx_agent_tool_effects_run_status ON agent_tool_effects(run_id, status);
CREATE INDEX idx_agent_tool_effects_thread_updated ON agent_tool_effects(thread_id, updated_at DESC);
CREATE INDEX idx_agent_tool_progress_run ON agent_tool_progress(run_id,sequence);
CREATE INDEX idx_context_artifacts_thread_created
        ON context_artifacts(thread_id, created_at);
CREATE INDEX idx_langgraph_checkpoints_thread_checkpoint
        ON langgraph_checkpoints(thread_id, checkpoint_ns, checkpoint_id DESC);
CREATE INDEX idx_research_task_events_call ON research_task_events(task_id,execution_kind,execution_id,call_id,event_type,created_at) WHERE call_id IS NOT NULL;
CREATE UNIQUE INDEX research_task_event_stream_sequence ON research_task_events(task_id,stream_sequence);
CREATE INDEX research_task_events_task_sequence ON research_task_events(task_id,sequence);
CREATE INDEX research_task_execution_task ON research_task_executions(task_id, created_at);
CREATE INDEX research_task_nodes_ready ON research_task_nodes(status,task_id);
CREATE INDEX research_tasks_project ON research_tasks(project_id, created_at);
CREATE TRIGGER agent_call_observations_immutable BEFORE UPDATE ON agent_call_observations
BEGIN SELECT RAISE(ABORT,'agent_call_observations_immutable'); END;
CREATE TRIGGER research_task_call_linked_event AFTER UPDATE OF task_id ON "agent_calls"
WHEN OLD.task_id IS NULL AND NEW.task_id IS NOT NULL BEGIN
  INSERT INTO research_task_events(task_id,event_type,execution_kind,execution_id,call_id,state,created_at)
  VALUES(NEW.task_id,'call_linked',NEW.execution_kind,NEW.run_id,NEW.call_id,NEW.state,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER research_task_call_reserved_event AFTER INSERT ON "agent_calls"
WHEN NEW.task_id IS NOT NULL BEGIN
  INSERT INTO research_task_events(task_id,event_type,execution_kind,execution_id,call_id,state,created_at)
  VALUES(NEW.task_id,'call_reserved',NEW.execution_kind,NEW.run_id,NEW.call_id,NEW.state,NEW.created_at);
END;
CREATE TRIGGER research_task_call_settled_event AFTER UPDATE OF state ON "agent_calls"
WHEN NEW.task_id IS NOT NULL AND NEW.state != OLD.state BEGIN
  INSERT INTO research_task_events(task_id,event_type,execution_kind,execution_id,call_id,state,created_at)
  VALUES(NEW.task_id,CASE WHEN NEW.state = 'unknown' THEN 'call_unknown' ELSE 'call_settled' END,
    NEW.execution_kind,NEW.run_id,NEW.call_id,NEW.state,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER research_task_created_event AFTER INSERT ON research_tasks BEGIN
  INSERT INTO research_task_events(task_id,event_type,state,reason,created_at)
  VALUES(NEW.id,'task_created',NEW.status,json_extract(NEW.snapshot_json,'$.statusReason'),NEW.created_at);
END;
CREATE TRIGGER research_task_effect_committed AFTER INSERT ON agent_tool_effect_results BEGIN
  INSERT INTO research_task_events(task_id,event_type,execution_kind,execution_id,state,reason,created_at)
  SELECT e.task_id,'effect_committed',e.kind,e.execution_id,'succeeded',NEW.operation_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM agent_tool_effects f JOIN research_task_executions e ON e.kind='chat' AND e.execution_id=f.run_id WHERE f.operation_id=NEW.operation_id;
END;
CREATE TRIGGER research_task_event_envelope AFTER INSERT ON research_task_events BEGIN
  INSERT INTO research_task_event_cursors(task_id,next_sequence) VALUES(NEW.task_id,1) ON CONFLICT DO NOTHING;
  UPDATE research_task_events SET stream_sequence=(SELECT next_sequence FROM research_task_event_cursors WHERE task_id=NEW.task_id),
    envelope_json=roc_task_event((SELECT next_sequence FROM research_task_event_cursors WHERE task_id=NEW.task_id),NEW.task_id,(SELECT project_id FROM research_tasks WHERE id=NEW.task_id),NEW.execution_id,NEW.event_type,
      json_object('taskId',NEW.task_id,'executionKind',NEW.execution_kind,'executionId',NEW.execution_id,'callId',NEW.call_id,'state',NEW.state,'reason',NEW.reason),NEW.created_at)
    WHERE sequence=NEW.sequence;
  UPDATE research_task_event_cursors SET next_sequence=next_sequence+1 WHERE task_id=NEW.task_id;
  DELETE FROM research_task_events WHERE task_id=NEW.task_id AND stream_sequence < (SELECT next_sequence-10000 FROM research_task_event_cursors WHERE task_id=NEW.task_id);
END;
CREATE TRIGGER research_task_execution_event AFTER INSERT ON research_task_executions BEGIN
  INSERT INTO research_task_events(task_id,event_type,execution_kind,execution_id,created_at)
  VALUES(NEW.task_id,'execution_linked',NEW.kind,NEW.execution_id,NEW.created_at);
END;
CREATE TRIGGER research_task_facts_immutable BEFORE UPDATE ON research_task_facts
BEGIN SELECT RAISE(ABORT,'research_task_facts_immutable'); END;
CREATE TRIGGER research_task_status_event AFTER UPDATE OF status,snapshot_json ON research_tasks
WHEN NEW.status != OLD.status OR json_extract(NEW.snapshot_json,'$.statusReason') IS NOT json_extract(OLD.snapshot_json,'$.statusReason')
BEGIN
  INSERT INTO research_task_events(task_id,event_type,state,reason,created_at)
  VALUES(NEW.id,'task_status',NEW.status,json_extract(NEW.snapshot_json,'$.statusReason'),json_extract(NEW.snapshot_json,'$.updatedAt'));
END;
CREATE TRIGGER session_messages_ad AFTER DELETE ON session_messages BEGIN
        INSERT INTO session_messages_fts(session_messages_fts, rowid, content)
          VALUES('delete', old.rowid, old.content);
      END;
CREATE TRIGGER session_messages_ai AFTER INSERT ON session_messages BEGIN
        INSERT INTO session_messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
CREATE TRIGGER session_messages_au AFTER UPDATE ON session_messages BEGIN
        INSERT INTO session_messages_fts(session_messages_fts, rowid, content)
          VALUES('delete', old.rowid, old.content);
        INSERT INTO session_messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
