import { AcpRuntime } from './AcpRuntime'
import type { RuntimeContext, RuntimeSink } from './AgentRuntime'
import type { SpawnJsonCli } from './JsonLineProcess'

/** Hermes owns provider credentials, tools and model defaults; Canvyard owns this session's UI. */
export class HermesAcpRuntime extends AcpRuntime {
  constructor(ctx: RuntimeContext, sink: RuntimeSink, options: {executable:string;spawn?:SpawnJsonCli;timeoutMs?:number}) {
    super(ctx, sink, {...options, provider:'hermes'})
  }
}
