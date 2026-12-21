import { brandEnv, loadConfig } from './config'
import { createApp } from './server'

const config = loadConfig()
const { app } = await createApp(config, {
  logger: true,
  webRoot: brandEnv('WEB_DIR'),
  allowedOrigin: brandEnv('ALLOWED_ORIGIN'),
})

let closing = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) return
    closing = true
    app.log.info(`${signal} received, shutting down`)
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error(err)
        process.exit(1)
      },
    )
  })
}

try {
  await app.listen({ host: config.host, port: config.port })
  app.log.info(`Canvyard daemon ready · data dir ${config.dataDir}`)
} catch (err) {
  app.log.error(err)
  process.exit(1)
}
