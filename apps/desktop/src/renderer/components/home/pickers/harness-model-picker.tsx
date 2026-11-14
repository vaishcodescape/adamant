import { useState, type ReactNode } from 'react'
import { type ProviderId } from '@adamant/desktop-contract'
import { openSettingsSection } from '@/components/home/data/composer-options'
import { HarnessModelPickerPanel } from '@/components/home/pickers/harness-model-picker-panel'
import {
  HarnessModelTrigger,
  type EffortStep,
} from '@/components/home/pickers/harness-model-trigger'
import { providerAvailability } from '@/components/home/pickers/provider-availability'
import { NarrowOnlyTooltip } from '@/components/home/toolbar/narrow-only-tooltip'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { useDetectedProvidersQuery } from '@/hooks/api/use-app'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import {
  EFFORT_LABEL,
  effectiveEffort,
  findModel,
  modelChipLabel,
} from '@/lib/providers/model-catalog'
import { activeProviderId, enabledProviderIds } from '@/lib/providers/provider-enablement'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

/** The Model chip and its popover: which provider, model and effort an Agent prompt asks for. */
export function HarnessModelPicker(props: { readonly disabled: boolean }): ReactNode {
  const chosenProvider = useComposerStore((state) => state.provider)
  // A provider switched off in Settings is not offered here, and a prompt whose chosen provider
  // was switched off runs on the first one that is still on.
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const providers = enabledProviderIds(disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  const models = useComposerStore((state) => state.models)
  const effort = useComposerStore((state) => state.effort)
  const setProvider = useComposerStore((state) => state.setProvider)
  const setModel = useComposerStore((state) => state.setModel)
  const setEffort = useComposerStore((state) => state.setEffort)
  const detected = useDetectedProvidersQuery()
  const availability = providerAvailability(detected.data, detected.isPending)

  const [open, setOpen] = useState(false)
  // The rail tab being looked at. It follows the selection, except for a provider whose CLI is
  // missing: that one can be browsed without the prompt being switched onto it.
  const [browsedTab, setBrowsed] = useState<ProviderId>(provider)
  const browsed = providers.includes(browsedTab) ? browsedTab : provider

  const list = useProviderModels(provider)
  const model = findModel(list.models, models[provider])
  const activeEffort = effectiveEffort(model, effort)
  const efforts = model.efforts
  const effortStep: EffortStep | null =
    activeEffort === null
      ? null
      : {
          label: EFFORT_LABEL[activeEffort],
          index: efforts.indexOf(activeEffort),
          count: efforts.length,
        }
  const unavailable = availability[provider] === 'missing'
  const summary = [
    PROVIDER_META[provider].label,
    model.label,
    effortStep === null ? null : `effort ${effortStep.label}`,
    unavailable ? 'not installed' : null,
  ]
    .filter((part): part is string => part !== null)
    .join(', ')

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // Every open starts on the provider that is selected, not the one last browsed.
        if (next) setBrowsed(provider)
      }}
    >
      <NarrowOnlyTooltip label={summary}>
        <PopoverTrigger asChild>
          <HarnessModelTrigger
            providerId={provider}
            label={modelChipLabel(provider, model)}
            summary={summary}
            effort={effortStep}
            unavailable={unavailable}
            disabled={props.disabled}
            data-testid="composer-model"
          />
        </PopoverTrigger>
      </NarrowOnlyTooltip>
      <HarnessModelPickerPanel
        providers={providers}
        browsedProvider={browsed}
        selectedProvider={provider}
        browsedModelId={models[browsed]}
        effort={effort}
        availability={availability}
        onBrowse={(next) => {
          setBrowsed(next)
          if (availability[next] !== 'missing') setProvider(next)
        }}
        onSelectModel={(next, option) => {
          setModel(next, option.id)
          setOpen(false)
        }}
        onEffortChange={setEffort}
        onOpenProviderSettings={() => {
          setOpen(false)
          openSettingsSection('providers')
        }}
      />
    </Popover>
  )
}
