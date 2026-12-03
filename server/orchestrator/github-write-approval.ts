import { z } from 'zod'

const Id = z.string().min(1).max(256)
const Sha = z.string().regex(/^[a-f\d]{40}$/i)
const Repository = z
  .string()
  .max(140)
  .regex(/^[a-z\d_.-]+\/[a-z\d_.-]+$/i)
const RepositoryPart = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z\d_.-]+$/i)
const Branch = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\p{C}]+$/u)
const FilePath = z
  .string()
  .min(1)
  .max(1000)
  .regex(/^[^\\\p{C}]+$/u)
  .refine((path) =>
    path
      .split('/')
      .every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'),
  )
const Target = z.object({
  repository_full_name: Repository.optional(),
  repository: Repository.optional(),
  owner: RepositoryPart.optional(),
  repo: RepositoryPart.optional(),
})
const TreeEntry = z
  .strictObject({
    path: FilePath,
    mode: z.enum(['100644', '100755']),
    type: z.literal('blob'),
    content: z.string().optional(),
    sha: Sha.optional(),
  })
  .refine(({ content, sha }) => (content === undefined) !== (sha === undefined))

const Write = z.discriminatedUnion('tool_name', [
  z.object({
    tool_name: z.literal('github.update_file'),
    tool_params: Target.extend({ branch: Branch, path: FilePath }),
  }),
  z.object({
    tool_name: z.literal('github.create_tree'),
    tool_params: Target.extend({
      base_tree_sha: Sha,
      tree_elements: z.array(TreeEntry).min(1).max(100),
    }),
  }),
  z.object({
    tool_name: z.literal('github.create_commit'),
    tool_params: Target.extend({
      tree_sha: Sha,
      parent_sha: Sha,
      additional_parent_shas: z.tuple([]).nullish(),
    }),
  }),
  z.object({
    tool_name: z.literal('github.update_ref'),
    tool_params: Target.extend({
      branch_name: Branch,
      sha: Sha,
      expected_sha: Sha.nullish(),
      force: z.literal(false).optional(),
    }),
  }),
])

const GitHubWrite = z.object({
  threadId: Id,
  turnId: Id,
  serverName: z.literal('codex_apps'),
  mode: z.literal('form'),
  requestedSchema: z.object({
    type: z.literal('object'),
    properties: z.strictObject({}),
    required: z.tuple([]).optional(),
  }),
  _meta: z.intersection(
    z.object({
      codex_approval_kind: z.literal('mcp_tool_call'),
      source: z.literal('connector'),
    }),
    Write,
  ),
})

/** Present exact targets without retaining file contents or accepting an incomplete file list. */
export function describeGitHubWrite(
  params: unknown,
  threadId: string | undefined,
  turnId: string | undefined,
): string | null {
  const request = GitHubWrite.safeParse(params)
  if (!request.success || request.data.threadId !== threadId || request.data.turnId !== turnId)
    return null
  const tool = request.data._meta
  // The connector can supply the repository as a full name or as owner and repo fields.
  const { repository_full_name, repository: repositoryName, owner, repo } = tool.tool_params
  if (Boolean(owner) !== Boolean(repo)) return null
  const ownerRepo = owner && repo ? `${owner}/${repo}` : undefined
  const destination = repository_full_name ?? repositoryName ?? ownerRepo
  if (
    !destination ||
    ![repository_full_name, repositoryName, ownerRepo].every(
      (name) => name === undefined || name.toLowerCase() === destination.toLowerCase(),
    )
  )
    return null
  const repository = `Repository: ${destination}`
  switch (tool.tool_name) {
    case 'github.update_file':
      return `${repository}\nBranch: ${tool.tool_params.branch}\nFile: ${tool.tool_params.path}`
    case 'github.create_tree': {
      const { base_tree_sha, tree_elements } = tool.tool_params
      const paths = tree_elements.map(
        ({ path, mode }) => `  ${path}${mode === '100755' ? ' (executable)' : ''}`,
      )
      const description = `Action: Prepare files for a commit\n${repository}\nBase tree: ${base_tree_sha}\nFiles:\n${paths.join('\n')}`
      return description.length <= 8000 ? description : null
    }
    case 'github.create_commit': {
      const { parent_sha, tree_sha } = tool.tool_params
      return `Action: Create a commit\n${repository}\nParent commit: ${parent_sha}\nFile tree: ${tree_sha}`
    }
    case 'github.update_ref': {
      const { branch_name, sha, expected_sha } = tool.tool_params
      const current = expected_sha ? `\nExpected current commit: ${expected_sha}` : ''
      return `Action: Push a commit\n${repository}\nBranch: ${branch_name}\nCommit: ${sha}${current}`
    }
  }
}
