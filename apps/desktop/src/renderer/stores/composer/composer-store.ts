import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
  AGENT_ACCESS_MODES,
  PROVIDER_IDS,
  isAgentAccessMode,
  isAgentMode,
  type AgentAccessMode,
  type AgentMode,
  type ProviderId,
} from '@adamant/desktop-contract'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL_ID,
  isEffortLevel,
  isModelId,
  isProviderId,
  type EffortLevel,
} from '@/lib/providers/model-catalog'

/**
 * Repair is where automatic healing is watched and switched (heals start on their own from failed
 * CI/CD runs); Agent is a prompt for the user's own coding agent.
 */
export type ComposerMode = 'repair' | 'agent'

// Most restrictive first, the order the access menu lists them in.
export const ACCESS_MODES = AGENT_ACCESS_MODES
export type AccessMode = AgentAccessMode

type ProviderModels = Readonly<Record<ProviderId, string>>

interface ComposerChoices {
  readonly mode: ComposerMode
  /** The repository Repair last sent to or the user last picked; null until there is one. */
  readonly repositoryId: string | null
  readonly provider: ProviderId
  /** The model chosen under each provider, so switching provider and back keeps the choice. */
  readonly models: ProviderModels
  /** One remembered level; a provider without an effort setting ignores it. */
  readonly effort: EffortLevel
  readonly access: AccessMode
  /** How an Agent prompt asks the agent to work: directly, plan first, debug, or split up. */
  readonly agentMode: AgentMode
}

interface ComposerState extends ComposerChoices {
  readonly setMode: (mode: ComposerMode) => void
  readonly setRepositoryId: (repositoryId: string | null) => void
  readonly setProvider: (provider: ProviderId) => void
  readonly setModel: (provider: ProviderId, modelId: string) => void
  readonly setEffort: (effort: EffortLevel) => void
  readonly setAccess: (access: AccessMode) => void
  readonly setAgentMode: (agentMode: AgentMode) => void
}

const DEFAULT_MODELS: ProviderModels = {
  claude: DEFAULT_MODEL_ID,
  codex: DEFAULT_MODEL_ID,
  cursor: DEFAULT_MODEL_ID,
  openrouter: DEFAULT_MODEL_ID,
}

const DEFAULT_CHOICES: ComposerChoices = {
  mode: 'repair',
  repositoryId: null,
  provider: 'claude',
  models: DEFAULT_MODELS,
  effort: DEFAULT_EFFORT,
  access: 'supervised',
  agentMode: 'agent',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readModels(value: unknown): ProviderModels {
  if (!isRecord(value)) return DEFAULT_MODELS
  const models: Record<ProviderId, string> = { ...DEFAULT_MODELS }
  for (const provider of PROVIDER_IDS) {
    const stored = value[provider]
    // The lists are the CLIs' own and change under us, so any well-formed id is kept; the picker
    // shows one an account no longer offers by name.
    if (isModelId(stored)) models[provider] = stored
  }
  return models
}

/**
 * Reads a saved blob field by field. The file is the user's to edit and outlives catalogue
 * changes, so anything this build does not recognise becomes the default rather than a value
 * the pickers cannot draw.
 */
export function readComposerChoices(saved: unknown): ComposerChoices {
  if (!isRecord(saved)) return DEFAULT_CHOICES
  return {
    mode: saved.mode === 'agent' ? 'agent' : 'repair',
    repositoryId:
      typeof saved.repositoryId === 'string' && saved.repositoryId.length > 0
        ? saved.repositoryId
        : null,
    provider: isProviderId(saved.provider) ? saved.provider : DEFAULT_CHOICES.provider,
    models: readModels(saved.models),
    effort: isEffortLevel(saved.effort) ? saved.effort : DEFAULT_CHOICES.effort,
    access: isAgentAccessMode(saved.access) ? saved.access : DEFAULT_CHOICES.access,
    agentMode: isAgentMode(saved.agentMode) ? saved.agentMode : DEFAULT_CHOICES.agentMode,
  }
}

export const useComposerStore = create<ComposerState>()(
  persist(
    (set) => ({
      ...DEFAULT_CHOICES,
      setMode: (mode) => set({ mode }),
      setRepositoryId: (repositoryId) => set({ repositoryId }),
      setProvider: (provider) => set({ provider }),
      setModel: (provider, modelId) =>
        set((state) => ({
          provider,
          models: { ...state.models, [provider]: isModelId(modelId) ? modelId : DEFAULT_MODEL_ID },
        })),
      setEffort: (effort) => set({ effort }),
      setAccess: (access) => set({ access }),
      setAgentMode: (agentMode) => set({ agentMode }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.composer)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state): ComposerChoices => ({
        mode: state.mode,
        repositoryId: state.repositoryId,
        provider: state.provider,
        models: state.models,
        effort: state.effort,
        access: state.access,
        agentMode: state.agentMode,
      }),
      merge: (saved, current) => ({ ...current, ...readComposerChoices(saved) }),
    },
  ),
)

/**
 * What is typed in each mode. Kept out of the persisted store on purpose: a draft survives
 * leaving Home for a heal tab and coming back, and is gone when the app quits.
 */
interface ComposerDraftState {
  readonly drafts: Readonly<Record<ComposerMode, string>>
  readonly setDraft: (mode: ComposerMode, text: string) => void
}

export const useComposerDraftStore = create<ComposerDraftState>((set) => ({
  drafts: { repair: '', agent: '' },
  setDraft: (mode, text) =>
    set((state) =>
      state.drafts[mode] === text ? state : { drafts: { ...state.drafts, [mode]: text } },
    ),
}))
