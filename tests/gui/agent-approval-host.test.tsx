import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { type AgentApprovalRequest } from '@adamant/desktop-contract'
import { AgentApprovalHost } from '@/components/workspace/agent-approval-host'
import { installMockBridge } from './test-utils'

it('shows the GitHub target and waits for a one-time choice', () => {
  const request: AgentApprovalRequest = {
    id: 'github-approval',
    kind: 'github-write',
    cwd: 'C:/Projects/cart',
    description: 'Repository: owner/cart\nBranch: main\nFile: src/cart.js',
  }
  const subscribe = vi.fn<(callback: (request: AgentApprovalRequest) => void) => () => void>(
    () => () => {},
  )
  const respond = vi.fn(async () => {})
  installMockBridge({ onAgentApproval: subscribe, respondAgentApproval: respond })
  render(<AgentApprovalHost />)
  const notify = subscribe.mock.calls[0]?.[0]
  expect(notify).toBeDefined()
  act(() => notify?.(request))

  const dialog = screen.getByRole('dialog', { name: 'Allow this change to be pushed to GitHub?' })
  expect(dialog.textContent).toContain(request.description)
  expect(respond).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Allow once' }))
  expect(respond).toHaveBeenCalledWith({ id: request.id, decision: 'allow' })
  expect(screen.queryByRole('dialog')).toBeNull()
})
