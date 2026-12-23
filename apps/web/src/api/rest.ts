import { DEFAULT_DASHBOARD_ID, type NamedDashboard, type DashboardsResponse, type WidgetDashboardsResponse } from '@canvyard/shared'
import type { UpdateStatus, UpdateJob } from '@canvyard/shared'
import type { CollaborationState, RolePreset, RolePresetInput, ProjectTask, CreateProjectTask, UpdateProjectTask } from '@canvyard/shared'
import type { ProjectChatHistory, ProjectChatEntry, ProjectChatSend } from '@canvyard/shared'
import type {
  ApiErrorResponse,
  CanvasChangesBody,
  CanvasSnapshotResponse,
  ContextResponse,
  EffectiveContextResponse,
  ListSubcontextsResponse,
  SubcontextResponse,
  CreateWorkspaceBody,
  HealthResponse,
  LocalAgentInfo,
  AgentModelCatalog,
  AgentSession,
  CliProvider,
  CliQuotaSnapshot,
  LocalFolderResponse,
  ProjectFilesResponse,
  ListSessionsResponse,
  ListWorkspacesResponse,
  PutContextBody,
  PutProjectEnvBody,
  ProjectEnvResponse,
  SessionHistoryResponse,
  SettleResponse,
  RestoreSessionResponse,
  UpdateWorkspaceBody,
  WorkspaceResponse,
  AgentAction,
  AgentCommunicationState,
  AgentDelivery,
  AgentRouteActivity,
  AgentConversation,
  AgentContextInspection,
  AgentContextCapture,
  DeliveryContextInspection,
  Widget,
  WidgetListResponse,
  WidgetPublication,
  WidgetSummary,
  DashboardWidgetsResponse,
  WidgetStateSnapshot,
  WidgetStateValues,
  RunWidgetActionBody,
  WidgetActionResult,
  DashboardLayout,
  DashboardPlacement,
  SubagentsResponse,
  NativeControls,
  NativeControlResponse,
  AgentPrompt,
  AgentPromptsResponse,
  PromptResponse,
  ChatCommandCatalog,
} from '@canvyard/shared'

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiClientError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  const res = await fetch(path, { ...init, headers })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const err = (await res.json()) as Partial<ApiErrorResponse>
      if (typeof err.error === 'string') message = err.error
    } catch {
      // ignore non-JSON error payload
    }
    throw new ApiClientError(res.status, message)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const api = {
  updates: () => request<UpdateStatus>('/api/updates', {cache: 'no-store', signal: AbortSignal.timeout(7000)}),
  checkUpdates: () => request<UpdateStatus>('/api/updates/check', {method: 'POST', headers: {'X-Canvyard-Update': '1'}, body: '{}', signal: AbortSignal.timeout(70_000)}),
  installUpdate: (version: string, requestId: string) => request<{job: UpdateJob}>('/api/updates', {method: 'POST', headers: {'X-Canvyard-Update': '1'}, body: JSON.stringify({version, requestId}), signal: AbortSignal.timeout(20_000)}),
  activateUpdate: (id: string) => request<{job: UpdateJob}>(`/api/updates/${encodeURIComponent(id)}/activate`, {method: 'POST', headers: {'X-Canvyard-Update': '1'}, body: '{}', signal: AbortSignal.timeout(20_000)}),
  cancelUpdate: (id: string) => request<{job: UpdateJob}>(`/api/updates/${encodeURIComponent(id)}/cancel`, {method: 'POST', headers: {'X-Canvyard-Update': '1'}, body: '{}', signal: AbortSignal.timeout(20_000)}),
  listProjectFiles: (id: string, directory: string) => request<ProjectFilesResponse>(`/api/workspaces/${encodeURIComponent(id)}/files?path=${encodeURIComponent(directory)}`),
  projectFileUrl: (id: string, path: string, preview = false) => `/api/workspaces/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(path)}${preview ? '&preview=1' : ''}`,
  uploadProjectFile: (id: string, path: string, file: File) => request<{ path: string }>(`/api/workspaces/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }),
  createProjectFolder: (id: string, path: string) => request<{ path: string }>(`/api/workspaces/${encodeURIComponent(id)}/files/folders?path=${encodeURIComponent(path)}`, { method: 'POST', body: '{}' }),
  deleteProjectFile: (id: string, path: string) => request<void>(`/api/workspaces/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  collaboration: (workspaceId: string) => request<CollaborationState>(`/api/workspaces/${encodeURIComponent(workspaceId)}/collaboration`, { cache: 'no-store' }),
  listRoles: (workspaceId?: string) => request<{roles: RolePreset[]}>(workspaceId ? `/api/workspaces/${encodeURIComponent(workspaceId)}/roles` : '/api/roles', { cache: 'no-store' }),
  createRole: (input: RolePresetInput, workspaceId?: string) => request<{role: RolePreset}>(workspaceId ? `/api/workspaces/${encodeURIComponent(workspaceId)}/roles` : '/api/roles', { method: 'POST', body: JSON.stringify(input) }),
  updateRole: (id: string, input: RolePresetInput, expectedRevision: number, workspaceId?: string) => request<{role: RolePreset}>(`${workspaceId ? `/api/workspaces/${encodeURIComponent(workspaceId)}` : '/api'}/roles/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({...input,expectedRevision}) }),
  deleteRole: (id: string, expectedRevision: number, workspaceId?: string) => request<void>(`${workspaceId ? `/api/workspaces/${encodeURIComponent(workspaceId)}` : '/api'}/roles/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({expectedRevision}) }),
  assignRole: (workspaceId: string, boxId: string, roleId: string | null) => request<{role: RolePreset | null}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/role`, { method: 'PUT', body: JSON.stringify({roleId}) }),
  createTask: (workspaceId: string, input: CreateProjectTask) => request<{task: ProjectTask}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/tasks`, { method: 'POST', body: JSON.stringify(input) }),
  updateTask: (workspaceId: string, id: string, input: UpdateProjectTask) => request<{task: ProjectTask}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteTask: (workspaceId: string, id: string, expectedRevision: number) => request<void>(`/api/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({expectedRevision}) }),
  sendTask: (workspaceId: string, id: string, expectedRevision: number, requestId: string) => request<{entry: ProjectChatEntry}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify({expectedRevision,requestId}) }),
  chatCommands: (sessionId: string) => request<ChatCommandCatalog>(`/api/sessions/${encodeURIComponent(sessionId)}/commands`, { cache: 'no-store' }),
  projectChat: (workspaceId: string, before?: string) => request<ProjectChatHistory>(`/api/workspaces/${encodeURIComponent(workspaceId)}/project-chat${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  sendProjectChat: (workspaceId: string, body: ProjectChatSend) => request<{entry:ProjectChatEntry}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/project-chat`, {method:'POST',body:JSON.stringify(body)}),
  cancelProjectConversation: (workspaceId: string) => request<{ok:boolean}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/project-chat/cancel`, {method:'POST'}),

  agentPrompts: (workspaceId: string, boxId: string) => request<AgentPromptsResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/prompts`, { cache: 'no-store' }),
  respondToAgent: (workspaceId: string, boxId: string, id: string, body: PromptResponse) => request<AgentPrompt>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/prompts/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(body) }),
  runWidgetAction: (workspaceId: string, id: string, body: RunWidgetActionBody) => request<WidgetActionResult>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/actions`, { method: 'POST', body: JSON.stringify(body) }),
  getWidgetActionResult: (workspaceId: string, id: string, requestId: string) => request<WidgetActionResult>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/actions/${encodeURIComponent(requestId)}`, { cache: 'no-store' }),
  setWidgetActions: (workspaceId: string, id: string, enabled: boolean) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/actions`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  subagents: (workspaceId: string) => request<SubagentsResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/subagents`, { cache: 'no-store' }),
  nativeControls: (workspaceId: string, boxId: string) => request<NativeControls>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/native-controls`, { cache: 'no-store' }),
  controlNative: (workspaceId: string, boxId: string, control: { requestId: string; action: 'send' | 'stop'; text?: string }) => request<NativeControlResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/native-controls`, { method: 'POST', body: JSON.stringify(control) }),
  setWidgetCover: (workspaceId: string, id: string, pngBase64: string) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/cover`, { method: 'PUT', body: JSON.stringify({ pngBase64 }) }),
  removeWidgetCover: (workspaceId: string, id: string) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/cover`, { method: 'DELETE' }),
  setDashboardLayout: (workspaceId: string, id: string, layout: DashboardLayout, dashboardId = DEFAULT_DASHBOARD_ID) => request<DashboardPlacement>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/dashboard-layout`, { method: 'PUT', body: JSON.stringify({ layout, dashboardId }), keepalive: true }),
  getWidgetState: (workspaceId: string, id: string) => request<WidgetStateSnapshot>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/state`, { cache: 'no-store' }),
  patchWidgetState: (workspaceId: string, id: string, patch: WidgetStateValues) => request<WidgetStateSnapshot>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/state`, { method: 'PATCH', body: JSON.stringify({ patch }), keepalive: true }),
  dashboards: () => request<DashboardsResponse>('/api/dashboards', { cache: 'no-store' }),
  createDashboard: (name: string) => request<{ dashboard: NamedDashboard }>('/api/dashboards', { method: 'POST', body: JSON.stringify({ name }) }),
  renameDashboard: (id: string, name: string) => request<{ dashboard: NamedDashboard }>(`/api/dashboards/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteDashboard: (id: string) => request<void>(`/api/dashboards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  widgetDashboards: (workspaceId: string, id: string) => request<WidgetDashboardsResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/dashboards`, { cache: 'no-store' }),
  dashboardWidgets: (dashboardId = DEFAULT_DASHBOARD_ID) => request<DashboardWidgetsResponse>(`/api/dashboard/widgets?dashboardId=${encodeURIComponent(dashboardId)}`, { cache: 'no-store' }),
  setWidgetPinned: (workspaceId: string, id: string, pinned: boolean, dashboardId = DEFAULT_DASHBOARD_ID) => request<{ widget: WidgetSummary } & WidgetDashboardsResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/pin`, { method: 'PATCH', body: JSON.stringify({ pinned, dashboardId }) }),
  refreshWidget: (workspaceId: string, id: string) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
  setWidgetRefresh: (workspaceId: string, id: string, enabled: boolean) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/refresh`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  listWidgets: (workspaceId: string) => request<WidgetListResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets`),
  getWidget: (workspaceId: string, id: string) => request<{ widget: Widget }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}`, { cache: 'no-store' }),
  approveWidget: (workspaceId: string, id: string, schema: Record<string, unknown>) => request<WidgetPublication>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({ schema }) }),
  dismissWidget: (workspaceId: string, id: string) => request<{ widget: WidgetSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/widgets/${encodeURIComponent(id)}/dismiss`, { method: 'POST' }),
  inspectAgentContext: (workspaceId:string,boxId:string) => request<AgentContextInspection>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/context-inspection`),
  contextCapture: (workspaceId:string,boxId:string,captureId:string) => request<AgentContextCapture>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/context-captures/${encodeURIComponent(captureId)}`),
  deliveryContext: (workspaceId:string,boxId:string,deliveryId:string) => request<DeliveryContextInspection>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/deliveries/${encodeURIComponent(deliveryId)}/context`),
  agentConversation: (workspaceId: string, boxId: string, peerBoxId: string, before?: string) => request<AgentConversation>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/conversation/${encodeURIComponent(peerBoxId)}${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  cancelAgentConversation: (workspaceId: string, boxId: string, peerBoxId: string) => request<{ok:boolean}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/conversation/${encodeURIComponent(peerBoxId)}/cancel`, {method:'POST'}),
  communicationActivity: (workspaceId: string) => request<{routes:AgentRouteActivity[];counts:Record<string,number>}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/communication-activity`),
  communicationCounts: (workspaceId: string) => request<{counts:Record<string,number>}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/communication-counts`),
  communication: (workspaceId: string, boxId: string) => request<AgentCommunicationState>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/communication`),
  sendToAgent: (workspaceId: string, boxId: string, action: AgentAction, requestId: string) => request<{delivery:AgentDelivery}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/communication`, {method:'POST',body:JSON.stringify({...action,requestId})}),
  pauseInbox: (workspaceId: string, boxId: string, paused: boolean) => request<{paused:boolean}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/inbox`, {method:'PATCH',body:JSON.stringify({paused})}),
  deliveryAction: (workspaceId: string, boxId: string, deliveryId: string, action: 'cancel'|'retry') => request<{ok:boolean}>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/deliveries/${encodeURIComponent(deliveryId)}`, {method:'POST',body:JSON.stringify({action})}),
  health: () => request<HealthResponse>('/api/health'),
  listAgents: () => request<{ agents: LocalAgentInfo[] }>('/api/agents'),
  listHermesProfiles: () => request<{profiles:import('@canvyard/shared').HermesProfileInfo[];current:string;message?:string}>('/api/agents/hermes/profiles', {cache:'no-store'}),
  listModels: (workspaceId: string, provider: CliProvider, refresh = false, profile?: string) => request<AgentModelCatalog>(`/api/workspaces/${encodeURIComponent(workspaceId)}/agents/${provider}/models?${new URLSearchParams({...(refresh ? {refresh:'true'} : {}),...(profile !== undefined ? {profile} : {})})}`),
  getQuota: (workspaceId: string, provider: CliProvider, refresh = false) => request<CliQuotaSnapshot>(`/api/workspaces/${encodeURIComponent(workspaceId)}/agents/${provider}/quota${refresh ? '?refresh=true' : ''}`),
  browseFolder: (directory?: string) => request<LocalFolderResponse>(`/api/local-folders${directory ? `?path=${encodeURIComponent(directory)}` : ''}`),

  listWorkspaces: () => request<ListWorkspacesResponse>('/api/workspaces'),
  deleteWorkspace: (id: string) => request<void>(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createWorkspace: (body: CreateWorkspaceBody) =>
    request<WorkspaceResponse>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWorkspace: (id: string, body: UpdateWorkspaceBody) =>
    request<WorkspaceResponse>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  getContext: (workspaceId: string) =>
    request<ContextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/context`),

  getEnv: (workspaceId: string) =>
    request<ProjectEnvResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/env`, { cache: 'no-store' }),

  putEnv: (workspaceId: string, body: PutProjectEnvBody) =>
    request<ProjectEnvResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/env`, {
      method: 'PUT', body: JSON.stringify(body),
    }),

  putContext: (workspaceId: string, body: PutContextBody) =>
    request<ContextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/context`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  getCanvasSnapshot: (workspaceId: string) =>
    request<CanvasSnapshotResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/canvas`),

  listSubcontexts: (workspaceId: string) =>
    request<ListSubcontextsResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/subcontexts`),

  getSubcontext: (workspaceId: string, slug: string, name: string) =>
    request<SubcontextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/subcontexts/${encodeURIComponent(slug)}?name=${encodeURIComponent(name)}`),

  putSubcontext: (workspaceId: string, slug: string, content: string) =>
    request<SubcontextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/subcontexts/${encodeURIComponent(slug)}`, {
      method: 'PUT', body: JSON.stringify({ content }),
    }),

  getEffectiveContext: (workspaceId: string, boxId: string) =>
    request<EffectiveContextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/context`),

  getAgentSoul: (workspaceId: string, boxId: string) =>
    request<ContextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/soul`),

  putAgentSoul: (workspaceId: string, boxId: string, content: string) =>
    request<ContextResponse>(`/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/soul`, {
      method: 'PUT', body: JSON.stringify({ content }),
    }),

  postCanvasChanges: (workspaceId: string, body: CanvasChangesBody, keepalive = false) =>
    request<{ put: number; removed: number; ignored: number }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/canvas/changes`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        keepalive,
      },
    ),

  listSettledSessions: (workspaceId: string) =>
    request<ListSessionsResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions?status=settled`,
    ),

  getSessionMessages: (sessionId: string) =>
    request<SessionHistoryResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`),

  forkConversation: (sessionId: string, messageId: string) =>
    request<SessionHistoryResponse & { conversations: AgentSession[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST', body: JSON.stringify({ messageId }),
    }),

  renameConversation: (sessionId: string, conversationTitle: string) =>
    request<{ session: AgentSession }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH', body: JSON.stringify({ conversationTitle }),
    }),

  deleteConversation: (workspaceId: string, boxId: string, sessionId: string) =>
    request<SessionHistoryResponse & { conversations: AgentSession[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/conversations/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    ),

  settleSession: (sessionId: string) =>
    request<SettleResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/settle`, {
      method: 'POST',
    }),

  settleBox: (workspaceId: string, boxId: string, title: string, color: string) =>
    request<SettleResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/boxes/${encodeURIComponent(boxId)}/settle`,
      {
        method: 'POST',
        body: JSON.stringify({ title, color }),
      },
    ),

  restoreSession: (sessionId: string) =>
    request<RestoreSessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/restore`, {
      method: 'POST',
    }),

  deleteSession: (sessionId: string) =>
    request<void>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),
}
