import type { AppContext } from '../context'

export function updateBusyReason(ctx: AppContext): string | null {
  try { ctx.sessions.assertUpdateAllowed() } catch { return 'An agent is working, stopping, or waiting for your response.' }
  const checks = [
    ["SELECT 1 FROM agent_deliveries WHERE status IN ('queued','running') LIMIT 1", 'Agent deliveries are queued or running.'],
    ["SELECT 1 FROM subagent_tasks WHERE status IN ('queued','running') OR native_status_unknown=1 LIMIT 1", 'A subagent is running or its status is unknown.'],
    ["SELECT 1 FROM native_controls WHERE state IN ('pending','queued','stopping') LIMIT 1", 'A subagent control is pending.'],
    ["SELECT 1 FROM widgets WHERE refresh_running=1 LIMIT 1", 'A widget is refreshing.'],
    ["SELECT 1 FROM widget_action_runs WHERE status='running' LIMIT 1", 'A widget action is running.'],
  ] as const
  for (const [sql, message] of checks) if (ctx.db.prepare(sql).get()) return message
  return null
}
