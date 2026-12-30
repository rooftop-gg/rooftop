/** Webhooks: what they post and the workflows they show. */

export interface WebhookEmbedField {
  name: string
  value: string
  inline?: boolean
}

export type WebhookWorkflowState = 'running' | 'passed' | 'failed' | 'cancelled'

export type WebhookWorkflowStepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface WebhookWorkflowStep {
  name: string
  state: WebhookWorkflowStepState
  seconds?: number
  info?: string
}

export interface WebhookWorkflow {
  state: WebhookWorkflowState
  steps: WebhookWorkflowStep[]
  error?: string
}

export interface WebhookEmbed {
  title?: string
  description?: string
  url?: string
  color?: number
  icon?: string
  /** Server-hosted 32-hex file ID of the repo/service logo shown in the embed header. */
  thumbnail?: string
  /** Server-hosted 32-hex file ID of the author avatar shown beside the embed footer. */
  authorAvatar?: string
  fields?: WebhookEmbedField[]
  workflow?: WebhookWorkflow
  footer?: string
  timestamp?: string
}

export interface WebhookMeta {
  id: string
  color?: string
  avatar?: string
}

/** Public metadata of a channel's incoming webhook (never includes its secret token). */
export interface WebhookSummary {
  id: string
  channel: string
  name: string
  color: string
  avatar?: string
  enabled: boolean
  createdBy: string
  createdAt: number
  lastUsedAt?: number
  messageCount: number
  tokenHint: string
  hasGithubSecret?: boolean
}
