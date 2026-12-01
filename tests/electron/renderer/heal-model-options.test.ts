import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  healModelOptions,
  healModelsEnabled,
} from '../../../apps/desktop/src/renderer/components/home/pickers/heal-model-options.ts'

const CLAUDE_LOCAL = [
  {
    id: 'default',
    label: 'Default',
    description: 'default',
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  { id: 'opus', label: 'Opus', description: 'opus', efforts: ['low', 'medium', 'high', 'xhigh'] },
  {
    id: 'sonnet',
    label: 'Sonnet',
    description: 'sonnet',
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'haiku',
    label: 'Haiku',
    description: 'haiku',
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
]

describe('heal model options', () => {
  it('offers the installed CLI models when the worker catalog has none', () => {
    const models = healModelOptions('claude', 'Claude', undefined, CLAUDE_LOCAL)
    assert.deepEqual(
      models.map((model) => model.id),
      ['', 'opus', 'sonnet', 'haiku'],
    )
  })

  it('keeps the installed CLI models when the worker catalog lists different ones', () => {
    const models = healModelOptions(
      'claude',
      'Claude',
      {
        provider: 'claude',
        available: true,
        transport: 'cli',
        via: 'Claude Code login',
        models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['high'] }],
      },
      CLAUDE_LOCAL,
    )
    assert.deepEqual(
      models.map((model) => model.id),
      ['', 'opus', 'sonnet', 'haiku', 'claude-sonnet-5-5'],
    )
  })

  it('drops ids and efforts a heal cannot save', () => {
    const models = healModelOptions(
      'codex',
      'Codex',
      {
        provider: 'codex',
        available: false,
        models: [
          { id: 'gpt-5.4', label: 'GPT-5.4', efforts: ['medium', 'high', 'max'] },
          { id: 'bad model', label: 'Bad', efforts: ['high'] },
          { id: 'model+plus', label: 'Plus', efforts: ['high'] },
          { id: 'a'.repeat(129), label: 'Long', efforts: ['high'] },
        ],
      },
      [{ id: 'gpt-5.4-codex', label: 'Codex', efforts: ['high', 'xhigh', 'max'] }],
    )
    assert.deepEqual(
      models.map((model) => model.id),
      ['', 'gpt-5.4-codex', 'gpt-5.4'],
    )
    assert.deepEqual(models.find((model) => model.id === 'gpt-5.4')?.efforts, ['medium', 'high'])
    assert.deepEqual(models.find((model) => model.id === 'gpt-5.4-codex')?.efforts, [
      'high',
      'xhigh',
    ])
  })

  it('stays selectable when the CLI is installed and the worker reports it missing', () => {
    assert.equal(healModelsEnabled(true, true), true)
    assert.equal(healModelsEnabled(true, false), false)
    assert.equal(healModelsEnabled(false, false), true)
  })
})
