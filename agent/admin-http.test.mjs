import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { createAdminServer } from './admin-http.mjs'

test('Код доступен только браузеру текущей попытки, подключённый аккаунт сохраняется', async () => {
  let state = {state:'disconnected'}
  let calls = 0
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const deviceAuth = {
    async status() { return {...state} },
    async start() {
      calls++
      if (calls === 1) { started.resolve(); await finish.promise }
      state = {state:'pending',userCode:'DEMO-' + calls,verificationUrl:'https://auth.openai.com/codex/device',expiresAt:'2030-01-01T10:00:00.000Z'}
      return {...state}
    }
  }
  const server = createAdminServer({deviceAuth, assetsDir:tmpdir()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const host = 'desk.example.org'
  const start = (cookie, origin = 'https://' + host) => call('POST','/api/device',cookie,origin)
  function call(method,path,cookie,origin) {
    return new Promise((resolve,reject) => {
      const headers = { host,'content-type':'application/json' }
      if (cookie) headers.cookie = cookie
      if (origin) headers.origin = origin
      const req = request({hostname:'127.0.0.1',port:server.address().port,path:'/openai-device'+path,method,headers},async res => {
        let text=''
        for await (const chunk of res) text += chunk
        resolve({status:res.statusCode, json:JSON.parse(text), cookie:res.headers['set-cookie']?.[0]})
      })
      req.on('error',reject)
      req.end(method==='POST' ? '{}' : undefined)
    })
  }
  try {
    assert.equal((await call('POST','/api/device')).status,403)
    assert.equal((await start(null,'https://different.example')).status,403)
    assert.equal((await start(null,'http://'+host)).status,403)
    assert.equal((await call('POST','/api/unlock')).status,404)
    assert.deepEqual((await call('GET','/api/status')).json,{state:'disconnected'})
    const opening = start()
    await started.promise
    for (const other of [await start(),await call('GET','/api/status')]) {
      assert.deepEqual(other.json,{state:'pending_elsewhere'})
      assert.equal(other.cookie,undefined)
    }
    finish.resolve()
    const first = await opening
    assert.match(first.cookie,/^pi_device_flow=[\w-]{43}; /)
    for (const flag of ['Path=/openai-device','HttpOnly','SameSite=Strict','Secure']) assert.ok(first.cookie.includes(flag))
    const cookie = first.cookie.split(';')[0]
    assert.equal(first.json.userCode,'DEMO-1')
    assert.deepEqual((await start(cookie)).json,first.json)
    assert.equal((await call('GET','/api/status',cookie)).json.userCode,'DEMO-1')
    assert.deepEqual((await call('GET','/api/status','pi_device_flow=unknown')).json,{state:'pending_elsewhere',expiresAt:state.expiresAt})
    assert.equal(calls,1)

    state = {state:'expired'}
    assert.deepEqual((await call('GET','/api/status',cookie)).json,{state:'expired'})
    const second = await start(cookie)
    assert.equal(second.json.userCode,'DEMO-2')
    assert.notEqual(second.cookie,first.cookie)
    assert.equal((await call('GET','/api/status',cookie)).json.state,'pending_elsewhere')
    state = {state:'connected'}
    for (const client of [undefined, cookie, second.cookie.split(';')[0]]) {
      assert.deepEqual((await start(client)).json,{state:'connected'})
      assert.deepEqual((await call('GET','/api/status',client)).json,{state:'connected'})
    }
    assert.equal(calls,2)
  } finally {
    finish.resolve()
    await new Promise(resolve=>server.close(resolve))
  }
})
