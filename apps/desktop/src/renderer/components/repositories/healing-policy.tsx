import { useState, type ReactNode } from 'react'
import { type RepositoryHealSettings } from '@adamant/desktop-contract'
import { HealModelPicker } from '@/components/home/pickers/heal-model-picker'
import { HealFallbacks } from '@/components/repositories/heal-fallbacks'
import { HealLimitStepper, healLimitSummary } from '@/components/repositories/heal-limit'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  healSettingsOf,
  useRepositoryPolicy,
  useRepositoryPolicyMutation,
  withPrimaryChoice,
} from '@/hooks/api/use-repository-policy'
import { useSignedIn } from '@/hooks/api/use-auth-status'
import { bridgeMessage } from '@/lib/api/data-client'

export function HealingPolicy(props: { readonly repositoryId: string }): ReactNode {
  const signedIn = useSignedIn()
  const saved = useRepositoryPolicy(props.repositoryId)
  const mutation = useRepositoryPolicyMutation(props.repositoryId)
  const [draft, setDraft] = useState<RepositoryHealSettings | null>(null)
  const status = saved.data
  const value = draft ?? (status === undefined ? null : healSettingsOf(status))
  const editable = value !== null && status?.canManage === true && !mutation.isPending
  const summary = status === undefined ? null : healLimitSummary(status)
  const save = (): void => {
    if (value === null) return
    mutation.mutate(value, { onSuccess: () => setDraft(null) })
  }
  return (
    <section className="flex flex-col gap-3" data-testid="repository-healing-policy">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-ui-sm font-medium">Healing factor</h2>
        <label className="flex items-center gap-2 text-ui-xs">
          <span>Automatic healing</span>
          <Switch
            checked={value?.automatic ?? false}
            disabled={!editable}
            onCheckedChange={(automatic) => value && setDraft({ ...value, automatic })}
          />
        </label>
      </div>
      <p className="text-ui-xs text-muted-foreground">
        When on, the worker heals failed default-branch checks, up to the daily limit. New
        repositories start with healing on. Saved settings apply to future heals; running heals keep
        their original model.
      </p>
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui-xs font-medium">Healing model</span>
        <HealModelPicker
          disabled={!editable}
          value={value?.modelSettings ?? {}}
          onChange={(choice) =>
            value &&
            setDraft({ ...value, modelSettings: withPrimaryChoice(value.modelSettings, choice) })
          }
        />
      </div>
      {value === null ? null : (
        <HealFallbacks
          disabled={!editable}
          value={value.modelSettings}
          onChange={(modelSettings) => setDraft({ ...value, modelSettings })}
        />
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="text-ui-xs font-medium">Daily limit</span>
          {summary === null ? null : (
            <span className="text-ui-xs text-muted-foreground">
              {summary.reached ?? summary.usage}
            </span>
          )}
        </div>
        <HealLimitStepper
          value={value?.maxHealsPerDay ?? 0}
          disabled={!editable}
          onChange={(maxHealsPerDay) => value && setDraft({ ...value, maxHealsPerDay })}
        />
      </div>
      {status !== undefined && !status.canManage ? (
        <p className="text-ui-xs text-muted-foreground">
          Only the GitHub installation owner or installer can change these settings.
        </p>
      ) : null}
      {saved.isError || mutation.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {bridgeMessage(saved.error ?? mutation.error, 'Healing settings are unavailable.')}
        </p>
      ) : null}
      {mutation.isSuccess && !draft ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          Saved for future heals on this repository.
        </p>
      ) : null}
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={!draft || mutation.isPending || !signedIn}
          onClick={save}
        >
          {mutation.isPending ? 'Saving…' : 'Save healing settings'}
        </Button>
      </div>
    </section>
  )
}
