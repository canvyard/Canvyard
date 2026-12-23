import type Database from 'better-sqlite3'

/**
 * Ordered, append-only list of migrations. The index + 1 is the schema
 * version stored in `PRAGMA user_version`. Never edit a shipped migration;
 * add a new one instead.
 */
const MIGRATIONS: readonly string[] = [
  /* 001 — Phase 1 core foundation */ `
  CREATE TABLE workspaces (
    id              TEXT PRIMARY KEY,
    slug            TEXT NOT NULL UNIQUE,
    name            TEXT NOT NULL,
    background_json TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    last_opened_at  INTEGER
  );

  CREATE TABLE canvas_schema (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    schema_json  TEXT NOT NULL
  );

  CREATE TABLE canvas_records (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    record_id    TEXT NOT NULL,
    type_name    TEXT NOT NULL,
    shape_type   TEXT,
    data_json    TEXT NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, record_id)
  );
  CREATE INDEX canvas_records_type ON canvas_records(workspace_id, type_name);

  CREATE TABLE agent_sessions (
    id                TEXT PRIMARY KEY,
    workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    box_id            TEXT NOT NULL,
    title             TEXT NOT NULL,
    color             TEXT NOT NULL,
    cli_provider      TEXT,
    cli_resume_id     TEXT,
    status            TEXT NOT NULL CHECK (status IN ('active', 'settled')),
    box_snapshot_json TEXT,
    created_at        INTEGER NOT NULL,
    settled_at        INTEGER
  );
  CREATE UNIQUE INDEX one_active_session_per_box
    ON agent_sessions(workspace_id, box_id) WHERE status = 'active';
  CREATE INDEX agent_sessions_workspace ON agent_sessions(workspace_id, status);

  CREATE TABLE messages (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('user', 'agent', 'system')),
    content    TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_session ON messages(session_id, created_at);
  `,
  /* 002 — Bind each canvas to an optional local code directory. */ `
  ALTER TABLE workspaces ADD COLUMN project_dir TEXT;
  `,
  /* 003 — Per-box model and reasoning overrides. */ `
  ALTER TABLE agent_sessions ADD COLUMN model TEXT NOT NULL DEFAULT '';
  ALTER TABLE agent_sessions ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT '';
  `,
  /* 004 — Preserve the active fallback across reconnects and daemon restarts. */ `
  ALTER TABLE agent_sessions ADD COLUMN fallback_for TEXT;
  `,
  /* 005 — Durable communication between connected boxes. */ `
  ALTER TABLE messages ADD COLUMN peer_json TEXT;
  CREATE TABLE agent_deliveries (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    from_box_id TEXT NOT NULL, to_box_id TEXT NOT NULL,
    from_title TEXT NOT NULL, to_title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('message','handoff')),
    content TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('user','agent')),
    status TEXT NOT NULL CHECK(status IN ('queued','running','delivered','failed','cancelled')),
    chain_id TEXT NOT NULL, hop INTEGER NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, error TEXT
  );
  CREATE INDEX agent_deliveries_inbox ON agent_deliveries(workspace_id,to_box_id,status,created_at);
  CREATE INDEX agent_deliveries_chain ON agent_deliveries(chain_id);
  CREATE TABLE agent_inboxes (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    box_id TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(workspace_id,box_id)
  );
  `,
  /* 006 — Associate recipient replies with the delivery that started their turn. */ `
  ALTER TABLE messages ADD COLUMN delivery_id TEXT;
  CREATE INDEX messages_delivery ON messages(delivery_id);
  CREATE INDEX agent_deliveries_pair ON agent_deliveries(workspace_id,from_box_id,to_box_id);
  UPDATE messages SET delivery_id=json_extract(peer_json,'$.deliveryId') WHERE role='user' AND peer_json IS NOT NULL;
  UPDATE messages AS reply SET delivery_id=(
    SELECT json_extract(request.peer_json,'$.deliveryId') FROM messages AS request
    WHERE request.session_id=reply.session_id AND request.role='user' AND request.rowid<reply.rowid
    ORDER BY request.rowid DESC LIMIT 1
  ) WHERE role='agent';
  `,
  /* 007 — Immutable context per runtime attempt; no reconstruction of old turns. */ `
  ALTER TABLE agent_deliveries ADD COLUMN source_request_id TEXT;
  CREATE TABLE agent_context_captures (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    box_id TEXT NOT NULL, request_id TEXT NOT NULL, delivery_id TEXT,
    provider TEXT, model TEXT NOT NULL, reasoning_effort TEXT NOT NULL,
    captured_at INTEGER NOT NULL, context_json TEXT NOT NULL, request_text TEXT NOT NULL,
    prompt TEXT, resuming INTEGER
  );
  CREATE INDEX context_captures_box ON agent_context_captures(workspace_id,box_id,captured_at);
  CREATE INDEX context_captures_delivery ON agent_context_captures(workspace_id,delivery_id);
  CREATE INDEX context_captures_request ON agent_context_captures(workspace_id,box_id,request_id);
  `,
  /* 008 — Reviewed widget artifacts, separate from their source agent sessions. */ `
  CREATE TABLE widgets (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    source_box_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    title TEXT NOT NULL, icon TEXT NOT NULL, html TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','published','dismissed','superseded')),
    created_at INTEGER NOT NULL, published_at INTEGER,
    UNIQUE(workspace_id, source_box_id, request_id)
  );
  CREATE INDEX widgets_workspace ON widgets(workspace_id,status,created_at);
  `,
  /* 009 — Approved background fetchers and durable refresh state/data. */ `
  ALTER TABLE widgets ADD COLUMN fetcher_script TEXT;
  ALTER TABLE widgets ADD COLUMN refresh_interval_seconds INTEGER NOT NULL DEFAULT 300;
  ALTER TABLE widgets ADD COLUMN refresh_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE widgets ADD COLUMN refresh_running INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE widgets ADD COLUMN approved_project_dir TEXT;
  ALTER TABLE widgets ADD COLUMN data_json TEXT;
  ALTER TABLE widgets ADD COLUMN last_attempt_at INTEGER;
  ALTER TABLE widgets ADD COLUMN last_success_at INTEGER;
  ALTER TABLE widgets ADD COLUMN next_refresh_at INTEGER;
  ALTER TABLE widgets ADD COLUMN refresh_error TEXT;
  CREATE INDEX widgets_refresh_due ON widgets(status,refresh_enabled,next_refresh_at);
  `,
  /* 010 — Dashboard pins refer to existing published widgets across projects. */ `
  ALTER TABLE widgets ADD COLUMN pinned_at INTEGER;
  CREATE INDEX widgets_dashboard ON widgets(pinned_at) WHERE pinned_at IS NOT NULL;
  `,
  /* 011 — User interface state is independent of fetched data and canvas size. */ `
  ALTER TABLE widgets ADD COLUMN ui_state_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE widgets ADD COLUMN ui_state_revision INTEGER NOT NULL DEFAULT 0;
  `,
  /* 012 — Dashboard placement is independent of project canvas geometry. */ `
  ALTER TABLE widgets ADD COLUMN dashboard_layout_json TEXT;
  ALTER TABLE widgets ADD COLUMN dashboard_layout_revision INTEGER NOT NULL DEFAULT 0;
  WITH placements AS (
    SELECT id,ROW_NUMBER() OVER (ORDER BY pinned_at DESC,rowid DESC)-1 AS slot
    FROM widgets WHERE status='published' AND pinned_at IS NOT NULL
  )
  UPDATE widgets SET dashboard_layout_json=(
    SELECT json_object('x',(slot%2)*504,'y',(slot/2)*444,'w',480,'h',420)
    FROM placements WHERE placements.id=widgets.id
  ) WHERE id IN (SELECT id FROM placements);
  `,
  /* 013 — Cover bytes stay separate from lightweight widget summaries. */ `
  ALTER TABLE widgets ADD COLUMN cover_version TEXT;
  ALTER TABLE widgets ADD COLUMN cover_width INTEGER;
  ALTER TABLE widgets ADD COLUMN cover_height INTEGER;
  CREATE TABLE widget_covers (
    widget_id TEXT PRIMARY KEY REFERENCES widgets(id) ON DELETE CASCADE,
    png BLOB NOT NULL
  );
  `,
  /* 014 — Durable delegated child sessions and their original request/result deliveries. */ `
  CREATE TABLE subagent_tasks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_box_id TEXT NOT NULL, child_box_id TEXT NOT NULL,
    root_box_id TEXT NOT NULL, depth INTEGER NOT NULL,
    request_id TEXT NOT NULL, task_key TEXT NOT NULL, title TEXT NOT NULL, task TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','needs_attention','cancelled')),
    delivery_id TEXT, result_delivery_id TEXT, created_at INTEGER NOT NULL, error TEXT,
    UNIQUE(workspace_id,parent_box_id,request_id,task_key),
    UNIQUE(workspace_id,child_box_id)
  );
  CREATE INDEX subagent_parent ON subagent_tasks(workspace_id,parent_box_id);
  CREATE INDEX subagent_delivery ON subagent_tasks(delivery_id);
  `,
  /* 015 — Observed native CLI children share durable canvas/history, never an app inbox. */ `
  ALTER TABLE subagent_tasks ADD COLUMN native_provider TEXT;
  ALTER TABLE subagent_tasks ADD COLUMN native_aliases_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE subagent_tasks ADD COLUMN native_draft TEXT NOT NULL DEFAULT '';
  ALTER TABLE subagent_tasks ADD COLUMN native_run_id TEXT;
  `,
  /* 016 — Native routing handles and idempotent direct-control requests. */ `
  ALTER TABLE subagent_tasks ADD COLUMN native_agent_id TEXT;
  ALTER TABLE subagent_tasks ADD COLUMN native_task_id TEXT;
  CREATE TABLE native_controls (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES subagent_tasks(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    state TEXT NOT NULL,
    message_id TEXT,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  `,
  /* 017 — Latest native context-window occupancy. */ `
  ALTER TABLE agent_sessions ADD COLUMN context_usage_json TEXT;
  `,
  /* 018 — Immutable approved actions and durable, non-replayed invocation receipts. */ `
  ALTER TABLE widgets ADD COLUMN actions_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE widgets ADD COLUMN actions_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE widgets ADD COLUMN actions_project_dir TEXT;
  CREATE TABLE widget_action_runs (
    widget_id TEXT NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    name TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','unknown')),
    data_json TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    PRIMARY KEY(widget_id,request_id)
  );
  `,
  /* 019 — Reviewed in-place revisions preserve artifact identity and user state. */ `
  ALTER TABLE widgets ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE widgets ADD COLUMN target_widget_id TEXT;
  ALTER TABLE widgets ADD COLUMN base_revision INTEGER;
  ALTER TABLE widgets ADD COLUMN applied_at INTEGER;
  `,
  /* 020 — Neutral observation endings and reversible automatic child archival. */ `
  ALTER TABLE subagent_tasks ADD COLUMN native_status_unknown INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE subagent_tasks ADD COLUMN native_last_turn TEXT NOT NULL DEFAULT '';
  ALTER TABLE subagent_tasks ADD COLUMN auto_archived_turn TEXT;
  ALTER TABLE subagent_tasks ADD COLUMN auto_archive_records_json TEXT;
  `,
  /* 021 — Project room requests and replies survive individual session deletion. */ `
  CREATE TABLE project_chat_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    text TEXT NOT NULL,
    recipients_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(workspace_id,request_id)
  );
  CREATE INDEX project_chat_workspace ON project_chat_messages(workspace_id,created_at);
  ALTER TABLE agent_deliveries ADD COLUMN project_chat_id TEXT REFERENCES project_chat_messages(id) ON DELETE CASCADE;
  CREATE INDEX project_chat_deliveries ON agent_deliveries(project_chat_id);
  CREATE TABLE project_chat_replies (
    id TEXT PRIMARY KEY,
    delivery_id TEXT NOT NULL REFERENCES agent_deliveries(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX project_chat_reply_delivery ON project_chat_replies(delivery_id);
  `,
  /* 022 — Keep the reviewed operation with its decision in chat history. */ `
  ALTER TABLE messages ADD COLUMN prompt_receipt_json TEXT;
  `,
  /* 023 — Reusable roles and a lightweight project task board. */ `
  CREATE TABLE role_presets (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, instructions TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE agent_roles (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    box_id TEXT NOT NULL, role_id TEXT NOT NULL REFERENCES role_presets(id) ON DELETE CASCADE,
    PRIMARY KEY(workspace_id,box_id)
  );
  CREATE TABLE project_tasks (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('todo','in_progress','blocked','done')),
    owner_box_id TEXT, blocked_by_json TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1,
    request_id TEXT NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE(workspace_id,request_id)
  );
  CREATE INDEX project_tasks_workspace ON project_tasks(workspace_id,created_at);
  CREATE TABLE task_action_receipts (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    box_id TEXT NOT NULL, request_id TEXT NOT NULL, action_key TEXT NOT NULL, payload_json TEXT NOT NULL,
    task_id TEXT NOT NULL,
    PRIMARY KEY(workspace_id,box_id,request_id,action_key)
  );
  INSERT INTO role_presets VALUES
    ('role-planner','Planner','Turn a goal into a focused, executable plan.','Identify the desired outcome and constraints. Break work into small tasks with acceptance criteria. Record dependencies and unresolved decisions. Keep the plan current as evidence changes.',1,0,0),
    ('role-builder','Builder','Implement and verify scoped changes.','Inspect the existing project before editing. Follow its conventions, keep changes focused, and preserve compatibility. Verify the resulting behavior and report what changed, what passed, and what remains.',1,0,0),
    ('role-reviewer','Reviewer','Find actionable problems and assess the evidence.','Review changes against requirements and actual behavior. Prioritize concrete correctness, security, and regression risks. Explain each finding with evidence and a practical remedy. Distinguish verified facts from uncertainty.',1,0,0),
    ('role-researcher','Researcher','Investigate questions and produce an evidence-based brief.','Clarify the question, inspect primary sources, compare credible alternatives, and cite supporting evidence. Separate observations from inference. Deliver a concise recommendation with relevant limitations.',1,0,0);
  `,
  /* 024 — A widget can have independent placements on multiple named dashboards. */ `
  CREATE TABLE dashboards (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  INSERT INTO dashboards(id,name,created_at) VALUES('default','Default',0);
  CREATE TABLE dashboard_widgets (
    dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
    widget_id TEXT NOT NULL REFERENCES widgets(id) ON DELETE CASCADE,
    pinned_at INTEGER,
    layout_json TEXT NOT NULL,
    layout_revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(dashboard_id,widget_id)
  );
  CREATE INDEX dashboard_widgets_widget ON dashboard_widgets(widget_id);
  INSERT INTO dashboard_widgets(dashboard_id,widget_id,pinned_at,layout_json,layout_revision)
    SELECT 'default',id,pinned_at,COALESCE(dashboard_layout_json,'{"x":0,"y":0,"w":480,"h":420}'),dashboard_layout_revision
    FROM widgets WHERE pinned_at IS NOT NULL OR dashboard_layout_json IS NOT NULL;
  `,
  /* 025 — Retry-safe external project and agent creation. */ `
  CREATE TABLE bridge_receipts (
    request_id TEXT PRIMARY KEY, payload TEXT NOT NULL, result TEXT NOT NULL
  );
  `,
  /* 026 — Optional per-project Hermes model override; empty inherits Hermes configuration. */ `
  ALTER TABLE workspaces ADD COLUMN hermes_model TEXT NOT NULL DEFAULT '';
  `,
  /* 027 — Profile-scoped Hermes sessions and app-history boundaries. */ `
  ALTER TABLE workspaces ADD COLUMN hermes_profile TEXT NOT NULL DEFAULT '';
  ALTER TABLE agent_sessions ADD COLUMN hermes_profile TEXT NOT NULL DEFAULT '';
  ALTER TABLE agent_sessions ADD COLUMN hermes_profile_key TEXT NOT NULL DEFAULT '';
  ALTER TABLE agent_sessions ADD COLUMN hermes_history_after TEXT;
  ALTER TABLE agent_context_captures ADD COLUMN hermes_profile TEXT NOT NULL DEFAULT '';
  `,
  /* 028 — Multiple conversations, with one durable selection per AgentBox. */ `
  DROP INDEX one_active_session_per_box;
  ALTER TABLE agent_sessions ADD COLUMN selected INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE agent_sessions ADD COLUMN conversation_title TEXT NOT NULL DEFAULT '';
  UPDATE agent_sessions SET selected=0 WHERE status='settled';
  CREATE UNIQUE INDEX one_selected_session_per_box
    ON agent_sessions(workspace_id,box_id) WHERE status='active' AND selected=1;
  CREATE INDEX sessions_box ON agent_sessions(workspace_id,box_id,status);
  `,
  /* 029 — Project-specific roles; existing roles remain global. */ `
  ALTER TABLE role_presets ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
  CREATE INDEX role_presets_workspace ON role_presets(workspace_id);
  `,
]

export function runMigrations(db: Database.Database): number {
  const current = db.pragma('user_version', { simple: true }) as number
  if (current > MIGRATIONS.length) {
    throw new Error(
      `app.db schema version ${current} is newer than this daemon supports (${MIGRATIONS.length}).`,
    )
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version]
    if (sql === undefined) break
    db.transaction(() => {
      db.exec(sql)
      db.pragma(`user_version = ${version + 1}`)
    })()
  }
  return MIGRATIONS.length
}
