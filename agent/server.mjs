import { createAgentServer } from './http.mjs'
import { fileURLToPath } from 'node:url'
import { createAdminServer } from './admin-http.mjs'
import { deviceAuth, identity, infer, readCredential } from './pi.mjs'

const configured = Number(process.env.AGENT_TIMEOUT_MS || 60000)
if (!Number.isFinite(configured) || configured < 1000 || configured > 85000) throw new Error('Invalid AGENT_TIMEOUT_MS.')
const port = Number(process.env.AGENT_PORT || 8787)
const host = process.env.AGENT_HOST || '0.0.0.0'
const server = createAgentServer({
  key:process.env.AGENT_KEY, identity, infer, timeoutMs:configured,
  ready:async () => { try { await readCredential(); return true } catch { return false } }
})
server.listen(port,host,() => console.log('Pi service listening on port ' + port))
const admin = createAdminServer({
  deviceAuth,
  assetsDir: fileURLToPath(new URL('./admin-ui/', import.meta.url)),
})
admin.listen(8788, host)
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
  admin.close()
  server.close()
  void deviceAuth.close()
})
