import { templateSchema, type EmailStyle, type SpaceConfig, type Template, type TemplateKind } from '../shared/schemas';

/** An error answered by the API (or a network failure, status 0). `code` is the stable machine-readable reason. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'Il server non risponde. Controlla che l’app sia avviata.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // an empty or non-JSON body
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string; issues?: { path: string; message: string }[] };
    throw new ApiError(res.status, d.error ?? 'error', d.message ?? `Errore ${res.status}`, d.issues);
  }
  return data as T;
}

const enc = encodeURIComponent;

// ---------------------------------------------------------------- response shapes (the routes of src/server/api)

export interface SpaceInfo {
  key: string;
  name: string;
  configured: boolean;
  company?: string;
  mailbox?: string;
  autoMode?: boolean;
  paused?: boolean;
  heldByThisPc?: boolean;
  handedOver?: boolean;
  leaseHolder?: { machineName: string; expiresAt: string } | null;
  error?: string;
}

/** An outgoing webhook as the API shows it: the secret is never sent, only whether one is stored. */
export interface WebhookView {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  hasSecret: boolean;
  /** The last delivery failed after the retries; null when it worked or nothing was sent yet. */
  failure: { error: string; at: string } | null;
}

export interface Badges {
  daApprovare: number;
  richiedeAttenzione: number;
  concluseNuove: number;
}

export type ConversationFilter = 'da_approvare' | 'richiede_attenzione' | 'conclusa' | 'in_corso' | 'senza_risposta';

export interface LeadSummary {
  commercialStatus?: { id: string; name: string } | null;
  issueKey: string;
  spaceKey: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  language: string | null;
  country: string | null;
  source: string | null;
  status: string;
  nextSendAt: string | null;
  seen: boolean;
  draftApproved: boolean;
  /** Only for `da approvare`: the version of the draft, sent back with the approval. */
  draftCreatedAt?: string;
}

export interface ThreadMessage {
  /** `note` is a Jira log entry that is not an email: shown as an event. */
  kind: 'sent' | 'received' | 'note';
  at: string;
  subject: string;
  text: string;
  messageId: string;
}

export interface DraftView {
  subject: string;
  body: string;
  approved: boolean;
  mailbox: string;
  language: string;
  createdAt: string;
}

export interface ApproveResult {
  issueKey: string;
  ok: boolean;
  error?: string;
}
export interface ApproveResponse {
  approved: number;
  results: ApproveResult[];
  sendsFromThisPc: Record<string, boolean>;
}

export interface QueueItem {
  id: number;
  issueKey: string;
  kind: string;
  dueAt: string;
  state: string;
  mailbox: string | null;
  email: string | null;
  name: string | null;
  company: string | null;
}
export interface ScheduledItem extends QueueItem {
  position: number | null;
  scheduledAt: string | null;
  sendPaused: boolean;
  suspended: boolean;
}

export interface SchedulingView {
  jiraMode: boolean;
  mailbox: string | null;
  paused: boolean;
  heldByThisPc: boolean;
  days: { date: string; count: number }[];
  items: ScheduledItem[];
  leads: { issueKey: string; nextKind?: TemplateKind | null; firstApproved?: boolean; jiraUrl: string; excerpt: string | null; suspended: boolean }[];
}

export type ScheduleChange =
  | { action: 'suspend'; value: boolean }
  | { action: 'pause'; kind: TemplateKind; value: boolean }
  | { action: 'reschedule'; kind: TemplateKind; dueAt: string }
  | { action: 'move'; before: string | null; after?: boolean };

export interface EmailPreview { html: string; text: string; subject: string; to: string; confirmation: string }
export interface LogRow {
  id: number;
  sentAt: string;
  spaceKey: string;
  mailbox: string;
  recipient: string;
  kind: string;
  subject: string | null;
  result: 'sent' | 'claimed' | 'failed';
  issueKey: string;
  jiraUrl: string | null;
}

export interface QueueResponse {
  paused: boolean;
  heldByThisPc: boolean;
  handedOver?: boolean;
  items: (QueueItem & Partial<ScheduledItem>)[];
  days?: SchedulingView['days'];
}

export interface JobInfo {
  id: number;
  type: string;
  state: 'pending' | 'running' | 'done' | 'failed';
  progress: number;
  error: string | null;
  updatedAt: string;
  params: { spaceKey?: string; kind?: TemplateKind; language?: string; count?: number; fromLang?: string; toLang?: string };
}

export interface HealthCheck {
  check: string;
  status: 'ok' | 'warn' | 'fail' | 'unknown';
  detail: string | null;
  checkedAt: string;
}
export interface MailboxHealth {
  address: string;
  displayName: string;
  light: 'green' | 'yellow' | 'red';
  blocked: boolean;
  manuallyUnblocked: boolean;
  /** Paused by a person in the shared configuration: no email leaves it, for any space. */
  paused?: boolean;
  problems: string[];
  checks: HealthCheck[];
}

export interface LocalSettingsView {
  machine: { id: string; name: string };
  jira: { baseUrl: string; email: string; credentialsStored: boolean } | null;
  ai: { provider: 'claude' | 'codex' };
  mailboxes: { address: string; displayName: string; smtpHost: string; smtpPort: number; imapHost: string; imapPort: number; firstUseDate: string; credentialsStored: boolean }[];
}

export interface VersionView {
  version: string;
  launcher: boolean;
  autoUpdate: boolean;
  status: {
    current: string;
    checkedAt: string | null;
    latest: string | null;
    state: 'idle' | 'checking' | 'downloading' | 'installing' | 'error';
    error: string | null;
    rejected: string[];
    autoUpdate: boolean;
  } | null;
}

export interface McpView {
  token: string;
  url: string;
  approvalNote: string;
}

export interface SetupPlan {
  spaceKey: string;
  create: { key: string; name: string; type: string }[];
  reuse: { key: string; name: string; id: string }[];
  conflicts: { key: string; name: string; id: string; existingType: string }[];
  screens: { id: string; name: string; missing: string[] }[];
  manualSteps: string[];
}

export type FieldMapping = Pick<SpaceConfig['fieldMap'], 'email' | 'firstName' | 'lastName' | 'company' | 'language' | 'country' | 'source' | 'emailBody' | 'followup1Body' | 'followup2Body' | 'emailSubject'>;
export interface JiraFieldOption { id: string; name: string; custom?: boolean; projectAvailable?: boolean | null }

export interface GenerateRequest {
  kind: TemplateKind;
  language: string;
  count?: number;
  brief?: string;
  example?: string;
}

export interface LeadEdit {
  revision: string;
  lead: { issueKey: string; status: string; nextSendAt?: string; commercialStatus?: { id: string; name: string }; emailSubject?: string; emailBody?: string; followup1Body?: string; followup2Body?: string };
  fieldMap: SpaceConfig['fieldMap'];
  transitions: { id: string; name?: string; to?: { id: string; name: string } }[];
}
export interface StatusInfo {
  status: string; reason: string; at: string | null; error: string | null; actions: string;
  lastOperation: { at: string; subject: string; text: string; note?: string } | null;
  reply: { at: string; text: string } | null;
  inbound: { kind: string; at: string } | null;
  event: { type: string; at: string } | null;
  syncErrors: string[];
}

export const api = {
  syncState: (key: string) => call<{ busy: boolean; lastSuccessAt: string | null }>('GET', `/api/spaces/${enc(key)}/sync`),
  syncJira: (key: string) => call<{ lastSuccessAt: string }>('POST', `/api/spaces/${enc(key)}/sync`, {}),
  commercialStatuses: (key: string) => call<{ statuses: { id: string; name: string }[] }>('GET', `/api/spaces/${enc(key)}/commercial-statuses`).then((r) => r.statuses),
  configTemplate: (key: string) => call<{ template: Partial<SpaceConfig> }>('GET', `/api/spaces/${enc(key)}/config-template`).then((r) => r.template),
  leadEdit: (key: string, issue: string) => call<LeadEdit>('GET', `/api/spaces/${enc(key)}/leads/${enc(issue)}/edit`),
  saveLead: (key: string, issue: string, changes: Record<string, unknown>) => call<{ ok: true }>('PUT', `/api/spaces/${enc(key)}/leads/${enc(issue)}/edit`, changes),
  statusInfo: (key: string, issue: string) => call<StatusInfo>('GET', `/api/spaces/${enc(key)}/leads/${enc(issue)}/status-info`),
  activateLead: (key: string, issue: string, kind: TemplateKind, confirmation: string, dueAt: string) => call<{ ok: true }>('POST', `/api/spaces/${enc(key)}/leads/${enc(issue)}/activate`, { kind, confirmation, dueAt }),
  approveFirst: (key: string, leads: { issueKey: string; revision: string; confirmation: string }[]) => call<{ results: ApproveResult[] }>('POST', `/api/spaces/${enc(key)}/leads/approve-first`, { leads }),
  spaces: () => call<{ spaces: SpaceInfo[] }>('GET', '/api/spaces').then((r) => r.spaces),
  config: (key: string) => call<{ config: SpaceConfig }>('GET', `/api/spaces/${enc(key)}/config`).then((r) => r.config),
  /** A partial change: the server merges it into the shared configuration. */
  saveConfig: (key: string, patch: Record<string, unknown>) =>
    call<{ config: SpaceConfig }>('PUT', `/api/spaces/${enc(key)}/config`, patch).then((r) => r.config),
  /** Sanitized HTML and plain-text version of a signature, exactly as it will be sent; nothing is written. */
  previewSignature: (key: string, html: string) =>
    call<{ html: string; text: string }>('POST', `/api/spaces/${enc(key)}/signature/preview`, { html }),
  /** The whole email (sample body, signature, opt-out line) as it will be sent; nothing is written. */
  previewEmail: (key: string, signatureHtml: string, style: EmailStyle) =>
    call<{ html: string; text: string }>('POST', `/api/spaces/${enc(key)}/email/preview`, { signatureHtml, style }),
  previewJiraEmail: (key: string, issueKey: string, kind: TemplateKind) =>
    call<EmailPreview>('GET', `/api/spaces/${enc(key)}/leads/${enc(issueKey)}/preview?kind=${kind}`),
  badges: (key: string) => call<Badges>('GET', `/api/spaces/${enc(key)}/badges`),

  conversations: (key: string, filter?: ConversationFilter) =>
    call<{ conversations: LeadSummary[] }>('GET', `/api/spaces/${enc(key)}/conversations${filter ? `?filter=${filter}` : ''}`).then((r) => r.conversations),
  conversation: (issueKey: string) =>
    call<{ lead: LeadSummary; messages: ThreadMessage[]; draft: DraftView | null }>('GET', `/api/conversations/${enc(issueKey)}`),
  markSeen: (issueKey: string) => call<{ ok: true }>('POST', `/api/conversations/${enc(issueKey)}/seen`),
  leads: (key: string) => call<{ leads: LeadSummary[] }>('GET', `/api/spaces/${enc(key)}/leads`).then((r) => r.leads),

  /** One call for any number of drafts, each with the version that was shown; the answer holds the result of each key. */
  approve: (drafts: { issueKey: string; createdAt: string }[]) => call<ApproveResponse>('POST', '/api/drafts/approve', { drafts }),
  editDraft: (issueKey: string, edit: { subject?: string; body: string }) =>
    call<{ draft: DraftView }>('PUT', `/api/drafts/${enc(issueKey)}`, edit).then((r) => r.draft),
  discardDraft: (issueKey: string) => call<{ ok: true; status: string }>('POST', `/api/drafts/${enc(issueKey)}/discard`),
  regenerateDraft: (issueKey: string) => call<{ draft: DraftView; classificazione: string }>('POST', `/api/drafts/${enc(issueKey)}/regenerate`),

  scheduling: (key: string) => call<SchedulingView>('GET', `/api/spaces/${enc(key)}/leads/scheduling`),
  scheduleLead: (key: string, issue: string, change: ScheduleChange) =>
    call<{ ok: true }>('PUT', `/api/spaces/${enc(key)}/leads/${enc(issue)}/schedule`, change),
  sendLead: (key: string, issue: string, kind: TemplateKind, confirmation: string, test: boolean) =>
    call<{ messageId: string; warnings: string[] }>('POST', `/api/spaces/${enc(key)}/leads/${enc(issue)}/send`, { kind, confirmation, test }),
  sendLog: (query: string) => call<{ rows: LogRow[]; next: boolean }>('GET', `/api/send-log?${query}`),
  queue: (key: string) => call<QueueResponse>('GET', `/api/spaces/${enc(key)}/queue`),
  pause: (key: string) => call<{ paused: true }>('POST', `/api/spaces/${enc(key)}/pause`),
  resume: (key: string) => call<{ paused: false }>('POST', `/api/spaces/${enc(key)}/resume`),
  takeLease: (key: string) => call<{ ok: true }>('POST', `/api/spaces/${enc(key)}/lease/take`),
  releaseLease: (key: string) => call<{ ok: true }>('POST', `/api/spaces/${enc(key)}/lease/release`, {}),

  templates: (key: string, lang?: string) =>
    call<{ spaceKey: string; language: string; languages: string[]; templates: Template[]; emptied: TemplateKind[] }>('GET', `/api/spaces/${enc(key)}/templates${lang ? `?lang=${enc(lang)}` : ''}`),
  /** Replaces all the templates of one language; validated with the shared schema before it leaves. */
  saveTemplates: (key: string, language: string, templates: Template[]) =>
    call<{ ok: true; count: number }>('PUT', `/api/spaces/${enc(key)}/templates`, { language, templates: templates.map((t) => templateSchema.parse(t)) }),
  generate: (key: string, req: GenerateRequest) => call<{ jobId: number }>('POST', `/api/spaces/${enc(key)}/templates/generate`, req),
  job: (id: number) => call<JobInfo>('GET', `/api/jobs/${id}`),
  jobs: (key: string) => call<{ jobs: JobInfo[] }>('GET', `/api/spaces/${enc(key)}/jobs`).then((r) => r.jobs),

  mailboxes: () => call<{ mailboxes: MailboxHealth[] }>('GET', '/api/health/mailboxes').then((r) => r.mailboxes),
  recheckMailbox: (address: string) => call<MailboxHealth>('POST', `/api/health/mailboxes/${enc(address)}/recheck`),
  unblock: (address: string) => call<MailboxHealth>('POST', `/api/health/mailboxes/${enc(address)}/unblock`),
  pauseMailbox: (address: string) => call<{ paused: true; spaces: string[] }>('POST', `/api/health/mailboxes/${enc(address)}/pause`),
  resumeMailbox: (address: string) => call<{ paused: false; spaces: string[] }>('POST', `/api/health/mailboxes/${enc(address)}/resume`),

  settings: () => call<LocalSettingsView>('GET', '/api/settings'),
  setAi: (provider: 'claude' | 'codex') => call<{ ai: { provider: string } }>('PUT', '/api/settings/ai', { provider }),

  version: () => call<VersionView>('GET', '/api/version'),
  setAutoUpdate: (enabled: boolean) => call<{ autoUpdate: boolean }>('PUT', '/api/settings/auto-update', { enabled }),
  checkUpdates: () => call<{ ok: true }>('POST', '/api/version/check', {}),

  /** The MCP token for the client snippets; the only call that returns it. */
  mcp: () => call<McpView>('GET', '/api/settings/mcp'),
  regenerateMcp: () => call<McpView>('POST', '/api/settings/mcp/regenerate'),

  webhooks: () => call<{ webhooks: WebhookView[]; eventTypes: string[] }>('GET', '/api/webhooks'),
  addWebhook: (b: { url: string; secret: string; events: string[]; enabled?: boolean }) => call<{ webhook: WebhookView }>('POST', '/api/webhooks', b),
  saveWebhook: (id: string, patch: { url?: string; secret?: string; events?: string[]; enabled?: boolean }) =>
    call<{ webhook: WebhookView }>('PUT', `/api/webhooks/${enc(id)}`, patch),
  deleteWebhook: (id: string) => call<{ ok: true }>('DELETE', `/api/webhooks/${enc(id)}`),
  testWebhook: (id: string) => call<{ ok: boolean; status?: number; error?: string }>('POST', `/api/webhooks/${enc(id)}/test`),

  setup: {
    connectExisting: (key: string, body: { confirm: true; configIssueKey: string; company: string; mailbox: string; defaultLanguage: string; fieldMap: Record<string, string> }) =>
      call<{ ok: true }>('POST', `/api/setup/spaces/${enc(key)}/connect-existing`, body),
    jiraTest: (b: { baseUrl: string; email: string; token: string }) =>
      call<{ ok: boolean; user?: { displayName: string }; spaces?: { key: string; name: string }[]; error?: string }>('POST', '/api/setup/jira/test', b),
    jiraSave: (b: { baseUrl: string; email: string; token: string }) =>
      call<{ ok: true; user: { displayName: string }; spaces: { key: string; name: string }[] }>('POST', '/api/setup/jira', b),
    aiTest: (provider: 'claude' | 'codex') => call<{ provider: string; ok: boolean; version?: string; error?: string }>('POST', '/api/setup/ai/test', { provider }),
    addMailbox: (b: { address: string; displayName: string; password: string; smtpHost: string; smtpPort: number; imapHost: string; imapPort: number; firstUseDate?: string; spfMechanisms?: string[]; dkimSelectors?: string[] }) =>
      call<{ mailbox: { address: string } }>('POST', '/api/setup/mailboxes', b),
    testMailbox: (address: string) =>
      call<{ smtp: 'ok' | 'fail' | 'unknown'; imap: 'ok' | 'fail'; imapError?: string }>('POST', `/api/setup/mailboxes/${enc(address)}/test`),
    fields: (project?: string) => call<{ fields: JiraFieldOption[] }>('GET', `/api/setup/fields${project ? `?project=${enc(project)}` : ''}`).then((r) => r.fields),
    plan: (key: string) => call<{ plan: SetupPlan }>('GET', `/api/setup/spaces/${enc(key)}/plan`).then((r) => r.plan),
    apply: (key: string, b: { confirm: true; company: string; mailbox: string; defaultLanguage: string; offer?: string; skipRoleAddresses?: boolean; preparationMode?: 'jira' | 'ai'; fieldMap: FieldMapping }) =>
      call<{ ok: true; config: SpaceConfig; manualSteps: string[] }>('POST', `/api/setup/spaces/${enc(key)}/apply`, b),
  },
};
