import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import { FakeStreamingChatModel } from '@langchain/core/utils/testing'
import { type ChatResult } from '@langchain/core/outputs'

/** Exercises the real Deep Agents harness without network calls. */
export class ScriptedDeepModel extends FakeStreamingChatModel {
  seen: BaseMessage[][] = []
  private script: AIMessage[]
  constructor(script: AIMessage[]) {
    super({ responses: [] })
    this.script = script
  }
  override bindTools() {
    return this
  }
  override async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const message = this.script[Math.min(this.seen.length, this.script.length - 1)]
    this.seen.push(messages)
    if (!message) throw new Error('Empty model script')
    return { generations: [{ text: '', message }] }
  }
}

let callId = 0
export const call = (name: string, args: Record<string, unknown>) =>
  new AIMessage({
    content: '',
    tool_calls: [{ name, args, id: `test-${++callId}`, type: 'tool_call' }],
  })

export const finalRepair = (patch = 'test patch') =>
  call('repair_result', {
    diagnosis: 'The implementation subtracts at src/sum.ts:2.',
    plan: 'Use addition and preserve the existing tests.',
    patch,
  })
