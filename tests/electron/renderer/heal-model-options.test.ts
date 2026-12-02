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
  it('offers versioned models and leaves out family names', () => {
    const models = healModelOptions(
      'claude',
      'Claude',
      {
        provider: 'claude',
        available: true,
        transport: 'cli',
        via: 'Claude Code login',
        models: [
          { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['high'] },
          { id: 'opus', label: 'Opus', efforts: ['high'] },
        ],
      },
      [
        ...CLAUDE_LOCAL,
        {
          id: 'claude-opus-5-5',
          label: 'Opus 5.5',
          description: 'claude-opus-5-5',
          efforts: ['high'],
        },
        {
          id: 'claude-fable-5-5',
          label: 'Fable 5.5',
          description: 'claude-fable-5-5',
          efforts: ['high'],
        },
      ],
    )
    assert.deepEqual(
      models.map((model) => model.id),
      ['', 'claude-opus-5-5', 'claude-fable-5-5', 'claude-sonnet-5-5'],
    )
  })

  it('drops unversioned Codex and Cursor names', () => {
    const codex = healModelOptions(
      'codex',
      'Codex',
      {
        provider: 'codex',
        available: true,
        models: [
          { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['high'] },
          { id: 'sol', label: 'Sol', efforts: ['high'] },
        ],
      },
      [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['high'] }],
    )
    assert.deepEqual(
      codex.map((model) => model.id),
      ['', 'gpt-6.1-sol', 'gpt-6.2-sol'],
    )
    const cursor = healModelOptions('cursor', 'Cursor', undefined, [
      { id: 'auto', label: 'Auto', efforts: [] },
      { id: 'composer-2.5', label: 'Composer 2.5', efforts: [] },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: [] },
    ])
    assert.deepEqual(
      cursor.map((model) => model.id),
      ['', 'composer-2.5', 'claude-opus-5-5'],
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
