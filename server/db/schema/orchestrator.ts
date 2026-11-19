import { sql } from 'drizzle-orm'
import {
  pgSchema,
  uuid,
  text,
  integer,
  boolean,
  bigint,
  jsonb,
  timestamp,
  primaryKey,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core'
import { users } from './users.ts'

export const orchestration = pgSchema('orchestrator')
export const orchestrationHosts = orchestration.table('hosts', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
export const orchestrationRepositories = orchestration.table(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hostId: uuid('host_id')
      .notNull()
      .references(() => orchestrationHosts.id),
    path: text('path').notNull(),
    maxAgents: integer('max_agents').notNull().default(2),
    paused: boolean('paused').notNull().default(false),
  },
  (table) => [
    uniqueIndex('orchestration_repository_path').on(table.hostId, table.path),
    check('orchestration_repository_limit', sql`${table.maxAgents} between 1 and 16`),
  ],
)
export const orchestrationWorkflows = orchestration.table(
  'workflows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => orchestrationRepositories.id),
    baseSha: text('base_sha').notNull(),
    status: text('status').notNull(),
    requestKey: text('request_key').notNull(),
    specification: text('specification').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('orchestration_workflow_request').on(table.repositoryId, table.requestKey),
    check(
      'orchestration_workflow_status',
      sql`${table.status} in ('running','succeeded','failed','cancelled')`,
    ),
  ],
)
export const orchestrationTasks = orchestration.table(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => orchestrationWorkflows.id),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    harness: text('harness').notNull(),
    model: text('model'),
    effort: text('effort'),
    status: text('status').notNull(),
    attempt: integer('attempt').notNull().default(0),
    availableAt: bigint('available_at', { mode: 'number' }).notNull().default(0),
    output: jsonb('output'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('orchestration_task_name').on(table.runId, table.name),
    index('orchestration_task_claim').on(table.status, table.availableAt),
    index('orchestration_task_run').on(table.runId, table.status),
    check(
      'orchestration_task_status',
      sql`${table.status} in ('waiting','queued','running','succeeded','failed','cancelled')`,
    ),
  ],
)
export const orchestrationDependencies = orchestration.table(
  'dependencies',
  {
    taskId: uuid('task_id')
      .notNull()
      .references(() => orchestrationTasks.id),
    dependencyId: uuid('dependency_id')
      .notNull()
      .references(() => orchestrationTasks.id),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.dependencyId] })],
)
export const orchestrationMessages = orchestration.table(
  'messages',
  {
    sequence: bigint('sequence', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    runId: uuid('run_id')
      .notNull()
      .references(() => orchestrationWorkflows.id),
    sender: uuid('sender')
      .notNull()
      .references(() => orchestrationTasks.id),
    recipient: uuid('recipient')
      .notNull()
      .references(() => orchestrationTasks.id),
    body: text('body').notNull(),
  },
  (table) => [index('orchestration_message_recipient').on(table.recipient, table.sequence)],
)
export const orchestrationEvents = orchestration.table(
  'events',
  {
    sequence: bigint('sequence', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    runId: uuid('run_id')
      .notNull()
      .references(() => orchestrationWorkflows.id),
    taskId: uuid('task_id').references(() => orchestrationTasks.id),
    type: text('type').notNull(),
    at: bigint('at', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
  },
  (table) => [index('orchestration_event_workflow').on(table.runId, table.sequence)],
)
