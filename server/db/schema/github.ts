import {
  pgTable,
  uuid,
  text,
  bigint,
  timestamp,
  uniqueIndex,
  index,
  jsonb,
  boolean,
  integer,
  check,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { type HealModelSettings } from '@adamant/contract'

/**
 * One table per concept (installation, repository), not one combined table, because
 * an installation can cover many repositories and the two have independent
 * lifecycles: an installation can be suspended while repository metadata (name,
 * default branch) still needs to be readable for historical runs.
 */
export const githubInstallations = pgTable(
  'github_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    githubInstallationId: bigint('github_installation_id', { mode: 'number' }).notNull(),
    accountLogin: text('account_login').notNull(),
    /**
     * GitHub's numeric id for the account. It is what links an installation to the
     * Adamant user who signed in with that account (user_identities.provider_user_id);
     * a login can be renamed. Null on rows written before it was recorded.
     */
    accountGithubId: bigint('account_github_id', { mode: 'number' }),
    /**
     * GitHub's numeric id for the person who installed the App (the `sender` of
     * `installation.created`). An organization never signs in, so for an org
     * installation this is the user whose merge setting applies. Null when the
     * installation was first seen some other way, such as the worker's sync.
     */
    installedByGithubId: bigint('installed_by_github_id', { mode: 'number' }),
    // 'User' or 'Organization' from GitHub. Not checked: the webhook stores
    // whatever the payload says, and GitHub may add account types.
    accountType: text('account_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('github_installations_installation_id_uidx').on(table.githubInstallationId),
  ],
)

/**
 * `githubRepoId` (GitHub's numeric repo ID) is the canonical unique key, NOT
 * (owner, name) — GitHub repos can be renamed or transferred, and the numeric ID
 * survives that. On repository transfer/reinstall, the application should
 * upsert on `githubRepoId` and update `installationId` rather than inserting a
 * second row.
 */
export const repositories = pgTable(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    installationId: uuid('installation_id')
      .notNull()
      .references(() => githubInstallations.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }).notNull(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    defaultBranch: text('default_branch').notNull().default('main'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('repositories_github_repo_id_uidx').on(table.githubRepoId),
    // Not unique: a name is only unique on GitHub at one moment. Delete and
    // recreate a repo, or rename one into a freed name, and a unique index
    // here failed every webhook for the new repository.
    index('repositories_owner_name_idx').on(table.owner, table.name),
    index('repositories_installation_id_idx').on(table.installationId),
  ],
)

/** Repository policy survives desktop restarts and applies to webhook and sync heals. */
// Healing is on for a new repository: a failed default-branch check starts a heal without anyone
// asking, at most `max_heals_per_day` times in any rolling 24 hours, so connecting many
// repositories to one model provider cannot spend its tokens unattended. The owner can switch it off.
export const repositoryHealSettings = pgTable(
  'repository_heal_settings',
  {
    repositoryId: uuid('repository_id')
      .primaryKey()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    automatic: boolean('automatic').notNull().default(true),
    modelSettings: jsonb('model_settings').$type<HealModelSettings>().notNull().default({}),
    maxHealsPerDay: integer('max_heals_per_day').notNull().default(3),
    /** Whether the sync resolves conflicting pull requests on its own. Not part of the heal settings. */
    resolveConflicts: boolean('resolve_conflicts').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'repository_heal_settings_max_heals_check',
      sql`${table.maxHealsPerDay} between 1 and 20`,
    ),
  ],
)
