import { useEffect } from 'react'
import { type AgentPromptContext } from '@adamant/desktop-contract'
import { useWorkspaceStatusQuery } from '@/hooks/api/use-workspace-files'
import { useAgentContextStore } from '@/stores/composer/agent-context-store'

/** The facts about the repository that a view knows beyond its checkout. */
export interface RepositoryFacts {
  readonly failingChecks: AgentPromptContext['failingChecks']
  readonly conflicts: AgentPromptContext['conflicts']
}

const NO_FACTS: RepositoryFacts = { failingChecks: [], conflicts: [] }

/**
 * Keeps one chat's prompt context current: the branch, what is uncommitted in the checkout (which
 * the agent's clean snapshot does not have) and, where the view knows them, the red checks and
 * conflicted pull requests. The next prompt sent from the chat carries it.
 */
export function useAgentContextPublisher(
  chatKey: string,
  folderPath: string | null,
  branch: string | null,
  facts: RepositoryFacts = NO_FACTS,
): void {
  const status = useWorkspaceStatusQuery(folderPath)
  const setContext = useAgentContextStore((state) => state.setContext)
  const data = status.data
  useEffect(() => {
    const paths =
      data === undefined
        ? []
        : [
            ...new Set(
              [...data.staged, ...data.changed, ...data.untracked].map((file) => file.path),
            ),
          ]
    setContext(chatKey, {
      branch,
      uncommitted: paths.slice(0, 40),
      failingChecks: facts.failingChecks.slice(0, 10),
      conflicts: facts.conflicts.slice(0, 10),
    })
  }, [branch, chatKey, data, facts, setContext])
}
