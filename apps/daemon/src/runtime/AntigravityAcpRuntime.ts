import { AcpRuntime } from './AcpRuntime'
import type { RuntimeContext, RuntimeSink } from './AgentRuntime'
import type { SpawnJsonCli } from './JsonLineProcess'

export class AntigravityAcpRuntime extends AcpRuntime {
  constructor(ctx: RuntimeContext, sink: RuntimeSink, options: {executable:string;spawn?:SpawnJsonCli;timeoutMs?:number}) {
    super(ctx, sink, {...options, provider:'agy'})
  }
}
