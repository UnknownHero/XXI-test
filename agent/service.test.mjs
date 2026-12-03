import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkInput, checkOutput, measuredUsage, providerFailure, validatedReply, ServiceError } from './contract.mjs'
import { createAgentServer } from './http.mjs'

test('схема отделяет данные заявки от полей ответа модели', () => {
  assert.deepEqual(checkInput('route',{text:'   Сбой на стойке  '}), {text:'Сбой на стойке'})
  assert.throws(() => checkInput('route',{text:'а',model:'other'}))
  assert.throws(() => checkInput('chat',{clinic:'МХЦ',messages:[{role:'system',text:'не сообщение пользователя'}]}))
  assert.throws(() => checkOutput('route','{"route":"ИТ","reply":"ответ","model":"из текста"}'))
  assert.throws(() => checkOutput('chat','{"reply":"ответ"}'))
  assert.deepEqual(checkOutput('chat','{"reply":"Где находится принтер?","draft":null,"title":"Принтер"}'),
    {reply:'Где находится принтер?',draft:null,title:'Принтер'})
})

test('HTTP ограничивает параллелизм, поддерживает отмену и скрывает внутренние ошибки', async () => {
  const identity = {provider:'openai-codex',model:'test-only',thinking:'medium'}
  let running = 0
  let peak = 0
  const server = createAgentServer({
    identity, key:'test-only',ready:async()=>false,timeoutMs:800,
    async infer(kind, input, signal) {
      running++
      peak = Math.max(peak, running)
      try {
        if (input.text === 'error') throw Error('private upstream text')
        await sleep(input.text === 'slow' ? 10000 : 1, null, {signal})
        return {route:'Уточнение',reply:'Уточните',meta:identity}
      } finally { running-- }
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const root = 'http://127.0.0.1:' + server.address().port
  const post = (text, signal) => fetch(root + '/route',{method:'POST',
    headers:{'X-Agent-Key':'test-only','Content-Type':'application/json'},body:JSON.stringify({text}),signal})
  try {
    assert.equal((await fetch(root + '/route',{method:'POST'})).status,401)
    const stop = new AbortController()
    const first = post('slow',stop.signal).catch(() => null)
    const second = post('slow')
    for (let i=0; i<200 && running<2; i++) await sleep(2)
    assert.equal(running,2)
    assert.equal((await post('overflow')).status,429)
    stop.abort()
    await first
    for (let i=0; i<200 && running>1; i++) await sleep(2)
    assert.equal((await post('ok')).status,200)
    assert.equal((await second).status,504)
    assert.equal(peak,2)
    const failure = await post('error')
    assert.equal(failure.status,502)
    assert.doesNotMatch(await failure.text(), /private upstream text/u)
    const health = await (await fetch(root + '/health')).json()
    assert.equal(health.active,0)
    assert.deepEqual(Object.keys(health.lastFailure).sort(), ['at','code','kind','status'])
    assert.equal(health.lastFailure.kind,'route')
    assert.equal(health.lastFailure.status,502)
    assert.equal(health.lastFailure.code,'PI_FAILURE')
    assert.doesNotMatch(JSON.stringify(health), /private upstream text/u)
  } finally {
    const closed = once(server,'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})

test('один fenced JSON проходит исходную схему, лишний текст отклоняется', () => {
  const block = String.fromCharCode(96).repeat(3)
  const obj = {reply:'Укажите кабинет',draft:null,title:'Кабинет'}
  const fenced = [block+'json',JSON.stringify(obj),block].join('\n')
  assert.deepEqual(checkOutput('chat',fenced),obj)
  assert.throws(() => checkOutput('chat','Пояснение\n'+fenced))
  assert.throws(() => checkOutput('chat',fenced+'\n'+fenced))
  assert.throws(() => checkOutput('chat',[block+'json','{"reply":42,"draft":null}',block].join('\n')))
})

test('единственная попытка исправления использует тот же контракт и учитывает обе генерации', async () => {
  const prompts = []
  const meta = {usage:{input:7,output:4},model:'test-only'}
  const result = await validatedReply('route',{text:'Сбой'},async prompt => {
    prompts.push(prompt)
    return {text:prompts.length===1 ? 'плохой ответ' : '{"route":"Уточнение","reply":"Что сломалось?","reason":"Не назван предмет","needsReview":true,"responder":"applicant"}',meta}
  })
  assert.equal(prompts.length,2)
  assert.equal(JSON.parse(prompts[0]).text,'Сбой')
  assert.equal(result.route,'Уточнение')
  assert.equal(result.meta.modelTurns,2)
  assert.deepEqual(result.meta.requestUsage,{input:14,output:8})
  let invalidCalls=0
  await assert.rejects(validatedReply('chat',{},async () => {
    invalidCalls++
    return {text:'{}',meta}
  }), {code:'INVALID_MODEL_OUTPUT'})
  assert.equal(invalidCalls,2)
  let mismatchCalls=0
  await assert.rejects(validatedReply('chat',{},async () => {
    mismatchCalls++
    throw new ServiceError(502,'PI_MODEL_MISMATCH','test mismatch')
  }), {code:'PI_MODEL_MISMATCH'})
  assert.equal(mismatchCalls,1)
})

test('Провайдерский usage отделяет чтение и запись кеша; неизвестный расход остаётся неизвестным', () => {
  assert.equal(measuredUsage(null),null)
  assert.equal(measuredUsage({input_tokens:1}),null)
  assert.deepEqual(measuredUsage({input_tokens:100,output_tokens:20,total_tokens:120,
    input_tokens_details:{cached_tokens:30,cache_write_tokens:10}}),
    {input:60,output:20,cacheRead:30,cacheWrite:10,totalTokens:120})
})
test('После ошибки второго хода сохраняется расход первого и отсутствие замера второго', async () => {
  const measured=measuredUsage({input_tokens:10,output_tokens:8})
  let index=0
  await assert.rejects(validatedReply('chat',{},async () => {
    if (++index===1) return {text:'bad',meta:{usage:measured,model:'fixture',durationMs:100,noTools:true}}
    const error=new ServiceError(502,'PI_UPSTREAM','Тестовый сбой')
    error.turnMeta={model:'fixture',usage:null,durationMs:25,noTools:true}
    throw error
  }),error=>{
    assert.deepEqual(error.turns.map(t=>[t.outcome,t.usage?.totalTokens??null,t.durationMs]),
      [['invalid_format',18,100],['error',null,25]])
    return true
  })
})

test('различает HTTP, остановки SSE и сбой соединения, скрывая исходную диагностику', () => {
  const cases = [
    [{http:401},'AUTH_UNAVAILABLE',503],
    [{http:403},'MODEL_ACCESS_DENIED',403],
    [{http:429},'PROVIDER_RATE_LIMIT',429],
    [{http:503},'PROVIDER_UNAVAILABLE',503],
    [{http:200,code:'rate_limit_exceeded'},'PROVIDER_RATE_LIMIT',429],
    [{http:200,code:'server_error'},'PROVIDER_UNAVAILABLE',503],
    [{http:200,message:'Codex stream ended without a stop reason'},'PROVIDER_CONNECTION_LOST',502],
    [{http:200,stopReason:'length'},'MODEL_OUTPUT_LIMIT',502],
    [{message:'fetch failed'},'PROVIDER_CONNECTION_LOST',502],
    [{http:400},'PROVIDER_REJECTED_REQUEST',502],
    [{http:200,message:'unrecognized failure'},'PI_UPSTREAM',502],
  ]
  for (const [detail,code,status] of cases) {
    const error = providerFailure({...detail,message:(detail.message || '') + ' PRIVATE_INPUT'})
    assert.equal(error.code,code)
    assert.equal(error.status,status)
    assert.doesNotMatch(error.message,/PRIVATE_INPUT/)
  }
})

test('ответ формы ссылается только на проверенную карточку или на собственное предложение этого хода', () => {
  const card={id:'syringes',title:'Шприцы',description:'Пополнение запаса.',fields:['Количество']}
  const knowledge={cards:[card],selectedId:null,ownProposal:null}
  const answer={reply:'Уточните количество.',draft:'Неполный текст',title:'Шприцы',templateId:'syringes',missingFields:['Количество'],proposal:null}
  const validate=(patch={})=>checkOutput('chat',JSON.stringify({...answer,...patch}),knowledge)
  assert.equal(validate().draft,null)
  assert.throws(()=>validate({templateId:'unpublished'}),{code:'INVALID_MODEL_OUTPUT'})
  assert.throws(()=>validate({missingFields:['Неизвестное поле']}),{code:'INVALID_MODEL_OUTPUT'})
  const proposal={title:'Вывоз упаковки',description:'Плановый вывоз.',fields:['Как часто']}
  assert.equal(validate({templateId:null,proposal,missingFields:['Как часто']}).draft,null)
  assert.throws(()=>validate({proposal}),{code:'INVALID_MODEL_OUTPUT'})
  assert.throws(()=>validate({templateId:null,proposal:null}),{code:'INVALID_MODEL_OUTPUT'})
})

test('Маршрутизация требует непротиворечивого адресата и принимает проверенный каталог',()=>{
  const card={id:'syringes',title:'Заказ шприцев',description:'Сведения для заказа.',fields:['Количество']}
  const knowledge={cards:[card],selectedId:null,ownProposal:null}
  const input={text:'Шприцы',knowledge,lastQuestion:'Сколько нужно?'}
  assert.deepEqual(checkInput('route',input),input)
  assert.throws(()=>checkInput('route',{...input,knowledge:{...knowledge,cards:Array(21).fill(card)}}))
  const value={route:'Уточнение',responder:'applicant',reply:'Сколько нужно?',needsReview:true,reason:'Не указано количество.'}
  assert.deepEqual(checkOutput('route',JSON.stringify(value)),value)
  for(const bad of [{...value,responder:'service'},{...value,needsReview:false},{...value,route:'ИТ'}, {...value,responder:undefined}])
    assert.throws(()=>checkOutput('route',JSON.stringify(bad)))
})

test('Типизированная схема: ответы и ошибки Pi привязаны к выбранным полям на /chat и /route',()=>{
  const card={id:'syringes',title:'Заказ шприцев',description:'Собрать сведения.',fields:['Количество'],
    fieldSpecs:[{label:'Количество',type:'number',integer:true,min:1}]}
  const knowledge={cards:[card],selectedId:'syringes',previousAnswers:{'Количество':'3'},previousErrors:{}}
  assert.deepEqual(checkInput('route',{text:'Шприцы',knowledge}).knowledge,knowledge)
  const data={reply:'Исправьте количество.',templateId:'syringes',
    fieldAnswers:{'Количество':-1},fieldErrors:{'Количество':'Минимум 1.'}}
  const route={...data,responder:'applicant',route:'Уточнение',needsReview:true,reason:'Введено -1.'}
  const answer=checkOutput('route',JSON.stringify(route),knowledge)
  assert.deepEqual(answer.fieldErrors,data.fieldErrors)
  assert.deepEqual(answer.fieldAnswers,data.fieldAnswers)
  assert.throws(()=>checkOutput('route',JSON.stringify({...route,fieldErrors:undefined}),knowledge))
  assert.throws(()=>checkOutput('route',JSON.stringify({...route,fieldAnswers:{'Чужое поле':'5'}}),knowledge))
  const chat={...data,proposal:null,draft:null,title:'Шприцы',missingFields:['Количество']}
  assert.deepEqual(checkOutput('chat',JSON.stringify(chat),knowledge).fieldErrors,data.fieldErrors)
  assert.throws(()=>checkOutput('chat',JSON.stringify({...chat,fieldAnswers:undefined}),knowledge))
})

test('Обычный ИТ-маршрут сохраняется при нерелевантном типизированном каталоге',()=>{
  const card={id:'syringes',title:'Шприцы',fields:['Количество'],description:'Заказ.',fieldSpecs:[{label:'Количество',type:'number'}]}
  const knowledge={cards:[card],selectedId:null}
  const value={route:'ИТ',responder:'service',needsReview:false,reply:'Передайте принтер ИТ.',reason:'Не печатает принтер.'}
  for (const empty of [{},{fieldErrors:{}},{fieldAnswers:{}},{fieldErrors:{},fieldAnswers:{}}])
    assert.deepEqual(checkOutput('route',JSON.stringify({...value,...empty}),knowledge),value)
  assert.throws(()=>checkOutput('route',JSON.stringify(value),{...knowledge,selectedId:card.id}))
  assert.throws(()=>checkOutput('route',JSON.stringify(value),knowledge,{title:'Шприцы',fields:card.fields,missingFields:[]}))
  assert.throws(()=>checkOutput('route',JSON.stringify({...value,templateId:card.id}),knowledge))
  assert.throws(()=>checkOutput('route',JSON.stringify({...value,templateId:'absent'}),knowledge))
  assert.throws(()=>checkOutput('route',JSON.stringify({...value,fieldAnswers:{Количество:2},fieldErrors:{}}),knowledge))
})

test('Маршрутизация создаёт типизированное предложение только для этого обращения и принимает ответ на его поля', () => {
  const proposal = { title:'Заказ ножниц',description:'Пополнение запаса ножниц.',
    fields:['Вид','Количество','Дата'], fieldSpecs:[
      {label:'Вид',type:'text'},{label:'Количество',type:'number',integer:true,min:1},{label:'Дата',type:'date'},
    ] }
  const route = {route:'Уточнение',responder:'applicant',needsReview:true,reply:'Какие ножницы, сколько и к какому сроку?',reason:'Нужны сведения поставки.',templateId:null,fieldAnswers:{},fieldErrors:{}}
  const knowledge = {cards:[],selectedId:null,ownProposal:null}
  const check = (v,ctx = knowledge) => checkOutput('route',JSON.stringify(v),ctx)
  assert.deepEqual(check({...route,proposal}).proposal,proposal)
  assert.deepEqual(check({...route,fieldAnswers:{Количество:3}}, {...knowledge,ownProposal:proposal}).fieldAnswers,{Количество:3})
  assert.throws(()=>check({...route,proposal,templateId:'syringes'}))
  assert.throws(()=>check({...route,proposal,fieldAnswers:{Другая:3}}))
  assert.throws(()=>check({...route,proposal:{...proposal,fieldSpecs:undefined}}))
})
