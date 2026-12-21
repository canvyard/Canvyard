import type { AgentRuntime, AgentRuntimeFactory, RuntimeSink, StopResult } from './AgentRuntime'

/** Phase 1 stand-in for a real CLI agent: replies with `Echo: <text>`. */
export class EchoRuntime implements AgentRuntime {
  readonly provider = null
  private readonly timers = new Set<NodeJS.Timeout>()

  constructor(
    private readonly sink: RuntimeSink,
    private readonly delayMs: number,
  ) {}

  send(text: string): void {
    this.sink.status('working')
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      this.sink.message(`Echo: ${text}`)
      if (this.timers.size === 0) this.sink.status('idle')
    }, this.delayMs)
    this.timers.add(timer)
  }

  stop(): Promise<StopResult> {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    return Promise.resolve({ resumeId: null })
  }
}

export class EchoRuntimeFactory implements AgentRuntimeFactory {
  constructor(private readonly delayMs = 600) {}

  create(_ctx: unknown, sink: RuntimeSink): AgentRuntime {
    return new EchoRuntime(sink, this.delayMs)
  }
}
