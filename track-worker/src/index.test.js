import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker from './index.js'
import { sha256Hex } from './hash.js'

function makeKvMock() {
  const store = new Map()
  return {
    async get(key) { return store.has(key) ? store.get(key) : null },
    async put(key, value) { store.set(key, value) },
    _store: store,
  }
}

function makeFailingKvMock() {
  return {
    async get() { throw new Error('KV get falhou (simulado)') },
    async put() { throw new Error('KV put falhou (simulado, ex: cota excedida)') },
  }
}

function makeEnv(overrides = {}) {
  return {
    PIXELS_JSON: JSON.stringify([{ pixel_id: '111', capi_token: 'tok', test_event_code: null }]),
    WEBHOOK_SECRET: 'segredo123',
    DOMAINS_JSON: JSON.stringify(['minhalp.com.br']),
    TRIGGERS_JSON: JSON.stringify([]),
    SESSION_ENRICHMENT_ENABLED: 'true',
    SESSION_TTL_DAYS: '7',
    DIAGNOSTICO_ATIVO: 'false',
    SESSIONS: makeKvMock(),
    ...overrides,
  }
}

function makeEnvWithIngest(overrides = {}) {
  return makeEnv({
    INGEST_URL: 'https://dashboard.teste.com/api/track/events/ingest',
    INGEST_SECRET: 'ingest-secret-123',
    INSTALLATION_ID: 'inst-1',
    ...overrides,
  })
}

function makeCtx() {
  const tasks = []
  return { waitUntil: task => tasks.push(task), _tasks: tasks }
}

test('GET /t.js retorna javascript com PageView automático', async () => {
  const env = makeEnv()
  const res = await worker.fetch(new Request('https://sinal.teste.com/t.js'), env)
  const body = await res.text()
  assert.equal(res.headers.get('Content-Type'), 'application/javascript; charset=utf-8')
  assert.match(body, /send\('PageView'\)/)
})

test('GET /t.js usa o próprio domínio do Worker como COLLECT_URL (script roda no domínio da página do cliente)', async () => {
  const env = makeEnv()
  const res = await worker.fetch(new Request('https://sinal.teste.com/t.js'), env)
  const body = await res.text()
  assert.match(body, /COLLECT_URL = "https:\/\/sinal\.teste\.com" \+ '\/collect'/)
})

test('GET /health retorna a contagem de pixels configurados', async () => {
  const env = makeEnv()
  const res = await worker.fetch(new Request('https://sinal.teste.com/health'), env)
  const json = await res.json()
  assert.equal(json.ok, true)
  assert.equal(json.pixels, 1)
})

test('OPTIONS /collect responde o preflight de CORS (senão o navegador cancela o sendBeacon real, sem erro nenhum)', async () => {
  const env = makeEnv()
  const req = new Request('https://sinal.teste.com/collect', {
    method: 'OPTIONS',
    headers: { Origin: 'https://minhalp.com.br', 'Access-Control-Request-Method': 'POST' },
  })
  const res = await worker.fetch(req, env)
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://minhalp.com.br')
  assert.match(res.headers.get('Access-Control-Allow-Methods'), /POST/)
})

test('POST /collect responde com Access-Control-Allow-Origin da origem permitida', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'abc' }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://minhalp.com.br')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect rejeita origem fora da allowlist', async () => {
  const env = makeEnv()
  const req = new Request('https://sinal.teste.com/collect', {
    method: 'POST',
    headers: { Origin: 'https://site-pirata.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_name: 'PageView', session_id: 'abc' }),
  })
  const res = await worker.fetch(req, env)
  assert.equal(res.status, 403)
})

test('POST /monitor avisa o dashboard (source: pixel) e NUNCA chama a Meta', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (reqUrl, init) => {
    calls.push({ url: String(reqUrl), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/monitor', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'InitiateCheckout', session_id: 'sess-ic', url: 'https://minhalp.com.br/checkout-click' }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.length, 1, 'só devia ter UMA chamada de fetch (o ingest), nenhuma pra graph.facebook.com')
    assert.doesNotMatch(calls[0].url, /graph\.facebook\.com/)
    const ingestBody = JSON.parse(calls[0].init.body)
    assert.equal(ingestBody.event_name, 'InitiateCheckout')
    assert.equal(ingestBody.source, 'pixel')
    assert.equal(ingestBody.session_id, 'sess-ic')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OPTIONS /monitor responde o preflight de CORS', async () => {
  const env = makeEnv()
  const req = new Request('https://sinal.teste.com/monitor', {
    method: 'OPTIONS',
    headers: { Origin: 'https://minhalp.com.br', 'Access-Control-Request-Method': 'POST' },
  })
  const res = await worker.fetch(req, env)
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://minhalp.com.br')
})

test('POST /monitor rejeita origem fora da allowlist', async () => {
  const env = makeEnv()
  const req = new Request('https://sinal.teste.com/monitor', {
    method: 'POST',
    headers: { Origin: 'https://site-pirata.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_name: 'InitiateCheckout', session_id: 'abc' }),
  })
  const res = await worker.fetch(req, env)
  assert.equal(res.status, 403)
})

test('POST /collect aceita origem permitida e envia pro Meta', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({}), { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'abc123', fbp: 'fb.1.111', url: 'https://minhalp.com.br/' }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
    assert.match(calls[0].url, /graph\.facebook\.com\/v20\.0\/111\/events/)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].event_name, 'PageView')
    assert.equal(sentBody.data[0].user_data.fbp, 'fb.1.111')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect salva sessão e e-mail no KV quando enriquecimento está ligado e new_session é true', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'Lead', session_id: 'sess1', url: 'https://minhalp.com.br/', new_session: true, params: { email: 'joao@exemplo.com' } }),
    })
    await worker.fetch(req, env)
    assert.ok(env.SESSIONS._store.has('sid:sess1'))
    const emailKeys = [...env.SESSIONS._store.keys()].filter(k => k.startsWith('email:'))
    assert.equal(emailKeys.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect grava a sessão 1 vez se ela não está no KV mesmo sem new_session (cookie apagado entre páginas), e não regrava depois', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'ViewContent', session_id: 'sess1', url: 'https://minhalp.com.br/produto' }),
    })
    await worker.fetch(req, env)
    assert.equal(env.SESSIONS._store.has('sid:sess1'), true)
    let puts = 0
    const put0 = env.SESSIONS.put
    env.SESSIONS.put = async (k, v, o) => { puts++; return put0(k, v, o) }
    await worker.fetch(new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'ViewContent', session_id: 'sess1', url: 'https://minhalp.com.br/produto' }),
    }), env)
    assert.equal(puts, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect regrava a sessão se ela já existe sem fbc e o evento atual trouxe um (fbclid chegou numa página depois da 1ª)', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnv()
    await env.SESSIONS.put('sid:sess-late-fbc', JSON.stringify({ fbp: 'fb.1.1', fbc: null, ip: '1.1.1.1', userAgent: 'ua-antiga', geo: { city: 'Paris' }, url: 'https://minhalp.com.br/', utm: { utm_source: 'facebook' }, src: 'organico' }))
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'ViewContent', session_id: 'sess-late-fbc', url: 'https://minhalp.com.br/pr2', fbc: 'fb.1.999.abc123' }),
    })
    await worker.fetch(req, env)
    const stored = JSON.parse(env.SESSIONS._store.get('sid:sess-late-fbc'))
    assert.equal(stored.fbc, 'fb.1.999.abc123')
    // o resto do que já estava salvo (geo/utm/src da 1ª página) não pode se perder na regravação
    assert.equal(stored.utm.utm_source, 'facebook')
    assert.equal(stored.geo.city, 'Paris')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect NÃO regrava a sessão que já existe e já tem fbc (evita gasto de KV sem necessidade)', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnv()
    await env.SESSIONS.put('sid:sess-has-fbc', JSON.stringify({ fbp: 'fb.1.1', fbc: 'fb.1.111.jah-tinha', ip: '1.1.1.1', userAgent: 'ua' }))
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'ViewContent', session_id: 'sess-has-fbc', url: 'https://minhalp.com.br/pr3' }),
    })
    const putSpy = []
    const originalPut = env.SESSIONS.put.bind(env.SESSIONS)
    env.SESSIONS.put = async (...args) => { putSpy.push(args[0]); return originalPut(...args) }
    await worker.fetch(req, env)
    assert.equal(putSpy.includes('sid:sess-has-fbc'), false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect inclui geo (hasheado) no evento, a partir de request.cf', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-geo', url: 'https://minhalp.com.br/' }),
    })
    req.cf = { city: 'São Paulo', regionCode: 'SP', country: 'BR', postalCode: '01310-100' }
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    assert.equal(userData.ct.length, 64)
    assert.equal(userData.st.length, 64)
    assert.equal(userData.zp.length, 64)
    assert.equal(userData.country.length, 64)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect hasheia email/telefone/nome capturados por formulário e coloca no user_data (em/fn/ln/ph/external_id), em vez de só custom_data', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event_name: 'Lead',
        session_id: 'sess-lead',
        url: 'https://minhalp.com.br/',
        params: { email: 'joao@exemplo.com', phone: '06 12 34 56 78', nome: 'João Silva' },
      }),
    })
    req.cf = { country: 'FR' }
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    const customData = sentBody.data[0].custom_data
    assert.equal(userData.em, await sha256Hex('joao@exemplo.com'))
    assert.equal(userData.external_id, userData.em)
    assert.equal(userData.fn, await sha256Hex('João'))
    assert.equal(userData.ln, await sha256Hex('Silva'))
    assert.equal(userData.ph, await sha256Hex('33612345678'))
    assert.equal(customData.email, undefined, 'email não devia sobrar no custom_data depois de ir pro user_data')
    assert.equal(customData.phone, undefined)
    assert.equal(customData.nome, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect mantém outros campos de params (não relacionados a identidade) no custom_data normalmente', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv({ TRIGGERS_JSON: JSON.stringify([{ tipo: 'video', meta_event: 'VideoProgress', config: {} }]) })
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event_name: 'VideoProgress',
        session_id: 'sess-video',
        url: 'https://minhalp.com.br/',
        params: { percentual: 75 },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].custom_data.percentual, 75)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart rejeita secret errado', async () => {
  const env = makeEnv()
  const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=errado', {
    method: 'POST',
    body: JSON.stringify({ event: 'PURCHASE_APPROVED', data: {} }),
  })
  const res = await worker.fetch(req, env)
  assert.equal(res.status, 401)
})

test('webhook da Hotmart aprovado hasheia dados do comprador e cruza sessão salva por e-mail', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const emailHash = await sha256Hex('joao@exemplo.com')
    await env.SESSIONS.put('email:' + emailHash, JSON.stringify({ fbp: 'fb.1.222', fbc: null, ip: '1.2.3.4', userAgent: 'ua-teste' }))

    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: { buyer: { name: 'João Silva', email: 'joao@exemplo.com' }, purchase: { transaction: 'HP123', price: { value: 97, currency_value: 'BRL' } } },
      }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    assert.equal(userData.em.length, 64)
    assert.equal(userData.fbp, 'fb.1.222')
    assert.equal(sentBody.data[0].event_name, 'Purchase')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart prioriza o cruzamento pelo sck (link de checkout) sobre o e-mail', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    // Sessão salva pelo sid (via decorador do link de checkout) tem um fbp
    // diferente da sessão salva por e-mail, o teste confirma que o sck vence.
    await env.SESSIONS.put('sid:sess-abc', JSON.stringify({ fbp: 'fb.1.333', fbc: null, ip: '9.9.9.9', userAgent: 'ua-sck', geo: { city: 'Paris', country: 'FR' } }))
    const emailHash = await sha256Hex('joao@exemplo.com')
    await env.SESSIONS.put('email:' + emailHash, JSON.stringify({ fbp: 'fb.1.222', fbc: null, ip: '1.2.3.4', userAgent: 'ua-email' }))

    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'João Silva', email: 'joao@exemplo.com' },
          purchase: { transaction: 'HP124', price: { value: 97, currency_value: 'BRL' }, origin: { sck: 'sess-abc' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    assert.equal(userData.fbp, 'fb.1.333')
    assert.equal(userData.ct.length, 64)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart usa fbp/fbc que vieram direto no link de checkout quando não achou sessão pelo sck (bloqueador de anúncio impediu só a gravação da sessão, não o link)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    // propositalmente NÃO grava nada em env.SESSIONS pro sck "sess-orfao" -
    // simula o bloqueador de rede que impediu a chamada /collect de salvar.
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'João Silva', email: 'joao@exemplo.com' },
          purchase: {
            transaction: 'HP126',
            price: { value: 97, currency_value: 'BRL' },
            origin: { sck: 'sess-orfao', fbp: 'fb.1.777.link-fallback', fbc: 'fb.1.888.link-fallback' },
          },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    assert.equal(userData.fbp, 'fb.1.777.link-fallback')
    assert.equal(userData.fbc, 'fb.1.888.link-fallback')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart prefere fbp/fbc da sessão cruzada por sck em vez do link, quando os dois existem (sessão é mais completa/recente)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    await env.SESSIONS.put('sid:sess-com-dados', JSON.stringify({ fbp: 'fb.1.333.sessao', fbc: 'fb.1.444.sessao', ip: '9.9.9.9', userAgent: 'ua' }))
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'João Silva' },
          purchase: {
            transaction: 'HP127',
            price: { value: 97, currency_value: 'BRL' },
            origin: { sck: 'sess-com-dados', fbp: 'fb.1.777.link', fbc: 'fb.1.888.link' },
          },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const userData = sentBody.data[0].user_data
    assert.equal(userData.fbp, 'fb.1.333.sessao')
    assert.equal(userData.fbc, 'fb.1.444.sessao')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart normaliza o telefone com o DDI do país do comprador antes de hashear', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Marie Curie', checkout_phone: '06 12 34 56 78', address: { country: 'France', country_iso: 'FR' } },
          purchase: { transaction: 'HP125', price: { value: 47, currency_value: 'EUR' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    const expectedHash = await sha256Hex('33612345678')
    assert.equal(sentBody.data[0].user_data.ph, expectedHash)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart manda sobrenome (ln) e prefere first_name/last_name da Hotmart em vez de quebrar buyer.name', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Xavier Bénéat', first_name: 'Xavier', last_name: 'Bénéat', email: 'xavier@exemplo.com' },
          purchase: { transaction: 'HP200', price: { value: 39.98, currency_value: 'EUR' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const userData = JSON.parse(calls[0].init.body).data[0].user_data
    assert.equal(userData.fn, await sha256Hex('Xavier'))
    assert.equal(userData.ln, await sha256Hex('Bénéat'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart usa e-mail com hash como external_id quando não tem CPF (comprador não-brasileiro)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Xavier Bénéat', email: 'xavier@exemplo.com', document: '' },
          purchase: { transaction: 'HP201', price: { value: 39.98, currency_value: 'EUR' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const userData = JSON.parse(calls[0].init.body).data[0].user_data
    assert.equal(userData.external_id, await sha256Hex('xavier@exemplo.com'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart usa purchase.approved_date como event_time (mais preciso que "agora")', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const approvedDateMs = 1784912744000
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Teste', email: 'teste@exemplo.com' },
          purchase: { transaction: 'HP202', price: { value: 39.98, currency_value: 'EUR' }, approved_date: approvedDateMs },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].event_time, Math.floor(approvedDateMs / 1000))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart manda event_source_url da sessão cruzada (a Hotmart não manda isso sozinha)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    await env.SESSIONS.put('sid:sess-url', JSON.stringify({ fbp: 'fb.1.1', fbc: null, ip: '1.1.1.1', userAgent: 'ua', url: 'https://minhalp.com.br/pr/' }))
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Teste', email: 'teste@exemplo.com' },
          purchase: { transaction: 'HP203', price: { value: 39.98, currency_value: 'EUR' }, origin: { sck: 'sess-url' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].event_source_url, 'https://minhalp.com.br/pr/')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart usa endereço de cobrança da Hotmart (mais preciso que geo por IP) quando vier preenchido', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Teste', email: 'teste@exemplo.com', address: { city: 'Lyon', zipcode: '69001', country_iso: 'FR' } },
          purchase: { transaction: 'HP204', price: { value: 39.98, currency_value: 'EUR' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const userData = JSON.parse(calls[0].init.body).data[0].user_data
    assert.equal(userData.ct, await sha256Hex('Lyon'))
    assert.equal(userData.zp, await sha256Hex('69001'))
    assert.equal(userData.country, await sha256Hex('FR'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart manda content_ids/content_name/content_type do produto no Purchase', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Teste', email: 'teste@exemplo.com' },
          product: { id: 7101989, name: 'Cours de massage tantrique' },
          purchase: { transaction: 'HP205', price: { value: 39.98, currency_value: 'EUR' } },
        },
      }),
    })
    await worker.fetch(req, env)
    const customData = JSON.parse(calls[0].init.body).data[0].custom_data
    assert.deepEqual(customData.content_ids, ['7101989'])
    assert.equal(customData.content_name, 'Cours de massage tantrique')
    assert.equal(customData.content_type, 'product')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect usa o event_id mandado pelo cliente (o mesmo que o script usa no pixel nativo, pra Meta fundir os dois)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-eid', url: 'https://minhalp.com.br/', event_id: 'client-gerado-uuid-123' }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].event_id, 'client-gerado-uuid-123')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect gera o próprio event_id quando o cliente não manda nenhum', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-no-eid', url: 'https://minhalp.com.br/' }),
    })
    await worker.fetch(req, env)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.match(sentBody.data[0].event_id, /^sess-no-eid:PageView:\d+$/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect ainda envia o evento pra Meta mesmo se a gravação no KV falhar', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv({ SESSIONS: makeFailingKvMock() })
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'abc123', url: 'https://minhalp.com.br/', params: { email: 'joao@exemplo.com' } }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart ainda envia o Purchase mesmo se a leitura do KV falhar', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv({ SESSIONS: makeFailingKvMock() })
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: { buyer: { name: 'João Silva', email: 'joao@exemplo.com' }, purchase: { transaction: 'HP123', price: { value: 97, currency_value: 'BRL' } } },
      }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
    const sentBody = JSON.parse(calls[0].init.body)
    assert.equal(sentBody.data[0].event_name, 'Purchase')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect avisa o dashboard (ingest) em segundo plano, sem atrasar a resposta', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-ingest', url: 'https://minhalp.com.br/' }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    assert.ok(ingestCall, 'esperava uma chamada pro INGEST_URL')
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.installation_id, 'inst-1')
    assert.equal(ingestBody.secret, 'ingest-secret-123')
    assert.equal(ingestBody.event_name, 'PageView')
    assert.equal(ingestBody.source, 'capi')
    assert.equal(ingestBody.session_id, 'sess-ingest')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect manda geo cru e UTM pro ingest (painel precisa mostrar de onde veio o visitante)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json', 'cf-connecting-ip': '9.9.9.9' },
      body: JSON.stringify({
        event_name: 'PageView',
        session_id: 'sess-utm',
        url: 'https://minhalp.com.br/?utm_source=facebook&utm_medium=cpc&utm_campaign=verao',
        utm: { utm_source: 'facebook', utm_medium: 'cpc', utm_campaign: 'verao' },
      }),
    })
    req.cf = { city: 'Paris', regionCode: 'IDF', country: 'FR', postalCode: '75001' }
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.geo_city, 'Paris')
    assert.equal(ingestBody.geo_country, 'FR')
    assert.equal(ingestBody.utm_source, 'facebook')
    assert.equal(ingestBody.utm_medium, 'cpc')
    assert.equal(ingestBody.utm_campaign, 'verao')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart avisa o dashboard (ingest) com session_hit true quando cruzou sessão', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    await env.SESSIONS.put('sid:sess-xyz', JSON.stringify({ fbp: 'fb.1.999', fbc: null, ip: '8.8.8.8', userAgent: 'ua', geo: null }))

    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Ana Souza', email: 'ana@exemplo.com' },
          purchase: { transaction: 'HP999', price: { value: 197, currency_value: 'BRL' }, origin: { sck: 'sess-xyz' } },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    assert.ok(ingestCall, 'esperava uma chamada pro INGEST_URL')
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.event_name, 'Purchase')
    assert.equal(ingestBody.session_hit, true)
    assert.equal(ingestBody.session_id, 'sess-xyz')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart propaga geo e UTM da sessão cruzada pro ingest do Purchase', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    await env.SESSIONS.put('sid:sess-utm2', JSON.stringify({
      fbp: 'fb.1.999', fbc: null, ip: '8.8.8.8', userAgent: 'ua',
      geo: { city: 'Lyon', region: 'ARA', country: 'FR', postalCode: '69001' },
      url: 'https://minhalp.com.br/?utm_source=facebook',
      utm: { utm_source: 'facebook', utm_medium: 'cpc' },
    }))

    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Ana Souza', email: 'ana@exemplo.com' },
          purchase: { transaction: 'HP998', price: { value: 197, currency_value: 'BRL' }, origin: { sck: 'sess-utm2' } },
        },
      }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.geo_city, 'Lyon')
    assert.equal(ingestBody.geo_country, 'FR')
    assert.equal(ingestBody.utm_source, 'facebook')
    assert.equal(ingestBody.utm_medium, 'cpc')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart NÃO manda pra Meta quando REQUIRE_TRACKER_SRC está ligado e o src não tem "-tracker" (venda de outro pixel/campanha)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ REQUIRE_TRACKER_SRC: 'true' })
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Outro Comprador', email: 'outro@exemplo.com' },
          purchase: { transaction: 'HP-OUTRO-PIXEL', price: { value: 97, currency_value: 'BRL' }, origin: { src: 'outro-pixel-campanha' } },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0, 'não devia mandar pra Meta')
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    assert.ok(ingestCall, 'ainda devia aparecer no nosso painel')
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.source, 'pixel')
    assert.equal(ingestBody.src, 'outro-pixel-campanha')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart MANDA pra Meta quando REQUIRE_TRACKER_SRC está ligado e o src tem "-tracker"', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ REQUIRE_TRACKER_SRC: 'true' })
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Comprador Rastreado', email: 'rastreado@exemplo.com' },
          purchase: { transaction: 'HP-RASTREADO', price: { value: 97, currency_value: 'BRL' }, origin: { src: 'pv-b-vs-nv-tracker' } },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1, 'devia mandar pra Meta')
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.source, 'capi')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart MANDA pra Meta quando REQUIRE_TRACKER_SRC está ligado, o src veio vazio, mas a sessão bateu pelo sck (venda real de anúncio, achado em produção: Francês perdeu vendas rastreadas porque origin.src às vezes vem vazio mesmo com sck e fbp/fbc reais)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ REQUIRE_TRACKER_SRC: 'true' })
    await env.SESSIONS.put('sid:sess-sem-src', JSON.stringify({ fbp: 'fb.1.111', fbc: 'fb.1.222', ip: '1.2.3.4', userAgent: 'ua', geo: { city: 'Lyon', country: 'FR' } }))
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Sessao Sem Src', email: 'semsrc@exemplo.com' },
          // origin.src ausente (não null explícito, o campo nem existe), exatamente o
          // formato real que a Hotmart manda quando o checkout daquela página não tinha
          // um "src" prévio pro nosso decorador colar o sufixo "-tracker".
          purchase: { transaction: 'HP-SEM-SRC', price: { value: 97, currency_value: 'BRL' }, origin: { sck: 'sess-sem-src' } },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1, 'devia mandar pra Meta mesmo sem src, por causa da sessão cruzada')
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.source, 'capi')
    assert.equal(ingestBody.session_hit, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart manda pra Meta normalmente quando REQUIRE_TRACKER_SRC não está ligado (comportamento padrão, compatível)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Sem Filtro', email: 'semfiltro@exemplo.com' },
          purchase: { transaction: 'HP-SEM-FILTRO', price: { value: 97, currency_value: 'BRL' } },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart NÃO manda pra Meta quando PURCHASE_PRODUCT_IDS_JSON tem produtos e o product.id da venda não está na lista (order bump/upsell)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ PURCHASE_PRODUCT_IDS_JSON: JSON.stringify(['7101989']) })
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Comprou Upsell', email: 'upsell@exemplo.com' },
          purchase: { transaction: 'HP-UPSELL', price: { value: 47, currency_value: 'BRL' } },
          product: { id: 7104911, name: 'Oral inoubliable' },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0, 'não devia mandar pra Meta, produto fora da lista')
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    assert.ok(ingestCall, 'ainda devia aparecer no nosso painel')
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.source, 'pixel')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart MANDA pra Meta quando PURCHASE_PRODUCT_IDS_JSON tem produtos e o product.id da venda está na lista (produto principal)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ PURCHASE_PRODUCT_IDS_JSON: JSON.stringify(['7101989']) })
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Comprou Principal', email: 'principal@exemplo.com' },
          purchase: { transaction: 'HP-PRINCIPAL', price: { value: 97, currency_value: 'BRL' } },
          product: { id: 7101989, name: 'Cours de massage tantrique' },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1, 'devia mandar pra Meta, produto principal')
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.source, 'capi')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart manda pra Meta qualquer produto quando PURCHASE_PRODUCT_IDS_JSON está vazio/ausente (comportamento padrão, compatível)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Sem Filtro de Produto', email: 'semfiltroproduto@exemplo.com' },
          purchase: { transaction: 'HP-SEM-FILTRO-PRODUTO', price: { value: 47, currency_value: 'BRL' } },
          product: { id: 999999, name: 'Qualquer Produto' },
        },
      }),
    })
    const res = await worker.fetch(req, env, ctx)
    assert.equal(res.status, 200)
    await Promise.all(ctx._tasks)
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sendToMeta tenta de novo quando a Meta responde erro 5xx (instabilidade passageira) e não desiste na 1ª falha', async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0
  globalThis.fetch = async (url) => {
    if (String(url).includes('graph.facebook.com')) {
      attempts += 1
      if (attempts < 2) return new Response('erro temporário', { status: 503 })
      return new Response('{}', { status: 200 })
    }
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: { buyer: { name: 'Retry Ok', email: 'retry@exemplo.com' }, purchase: { transaction: 'HP-RETRY-OK', price: { value: 97, currency_value: 'BRL' } } },
      }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)
    assert.equal(attempts, 2, 'esperava 2 tentativas antes de aceitar sucesso')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart marca capi_send_ok:false no ingest quando a Meta rejeita definitivamente (ex: token inválido), hoje isso ficava invisível, sempre marcado como enviado', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('graph.facebook.com')) return new Response('token inválido', { status: 400 })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: { buyer: { name: 'Falha Meta', email: 'falha@exemplo.com' }, purchase: { transaction: 'HP-FALHA', price: { value: 97, currency_value: 'BRL' } } },
      }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const metaCalls = calls.filter(c => c.url.includes('graph.facebook.com'))
    assert.equal(metaCalls.length, 1, 'erro 4xx não deveria gerar retry (não adianta tentar de novo com o mesmo token inválido)')

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.capi_send_ok, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart marca capi_send_ok:true no ingest quando a Meta aceita, e manda event_id estável (purchase:<transaction>) pra evitar duplicar no nosso próprio painel se a Hotmart reenviar o webhook', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: { buyer: { name: 'Sucesso', email: 'sucesso@exemplo.com' }, purchase: { transaction: 'HP-SUCESSO', price: { value: 97, currency_value: 'BRL' } } },
      }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.capi_send_ok, true)
    assert.equal(ingestBody.event_id, 'purchase:HP-SUCESSO')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart não marca capi_send_ok (fica null/ausente) quando a venda nem foi enviada por causa do REQUIRE_TRACKER_SRC, capi_send_ok só faz sentido pra quem foi de fato tentado', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest({ REQUIRE_TRACKER_SRC: 'true' })
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({
        event: 'PURCHASE_APPROVED',
        data: {
          buyer: { name: 'Outro Pixel', email: 'outro@exemplo.com' },
          purchase: { transaction: 'HP-OUTRO-PIXEL', price: { value: 97, currency_value: 'BRL' }, origin: { src: 'outro-pixel-qualquer' } },
        },
      }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0)
    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.capi_send_ok, null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect manda event_id e capi_send_ok:true pro ingest quando a Meta aceita o PageView', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-evtid', event_id: 'evt-abc-123' }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.event_id, 'evt-abc-123')
    assert.equal(ingestBody.capi_send_ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect marca capi_send_ok:false quando a Meta rejeita o PageView (hoje ficava marcado como "capi" mesmo falhando)', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('graph.facebook.com')) return new Response('erro', { status: 400 })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'sess-falha-pv' }),
    })
    await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)

    const ingestCall = calls.find(c => c.url === env.INGEST_URL)
    const ingestBody = JSON.parse(ingestCall.init.body)
    assert.equal(ingestBody.capi_send_ok, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})


// ---------- testes de segurança (ataques simulados) ----------
function collectReq(origin, body) {
  return new Request('https://sinal.teste.com/collect', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('ataque: origem falsa que só CONTÉM o domínio do cliente é recusada', async () => {
  const res = await worker.fetch(collectReq('https://minhalp.com.br.site-do-atacante.net', { event_name: 'PageView', session_id: 's1' }), makeEnv())
  assert.equal(res.status, 403)
})

test('subdomínio de verdade do cliente continua aceito', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const res = await worker.fetch(collectReq('https://www.minhalp.com.br', { event_name: 'PageView', session_id: 's1' }), makeEnv())
    assert.notEqual(res.status, 403)
  } finally { globalThis.fetch = originalFetch }
})

test('ataque: sem domínio cadastrado, ninguém consegue mandar evento', async () => {
  const res = await worker.fetch(collectReq('https://qualquer.com', { event_name: 'PageView', session_id: 's1' }), makeEnv({ DOMAINS_JSON: '[]' }))
  assert.equal(res.status, 403)
})

test('ataque: Purchase forjado pelo /collect é recusado (venda só vem pelo webhook)', async () => {
  let called = false
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { called = true; return new Response('{}', { status: 200 }) }
  try {
    const res = await worker.fetch(collectReq('https://minhalp.com.br', { event_name: 'Purchase', session_id: 's1', params: { value: 99999, currency: 'BRL' } }), makeEnv())
    assert.equal(res.status, 400)
    assert.equal(called, false)
  } finally { globalThis.fetch = originalFetch }
})

test('ataque: corpo gigante (tentativa de encher o banco) é recusado', async () => {
  const res = await worker.fetch(collectReq('https://minhalp.com.br', { event_name: 'PageView', session_id: 's1', lixo: 'x'.repeat(20000) }), makeEnv())
  assert.equal(res.status, 400)
})

test('ataque: webhook com GET é recusado', async () => {
  const res = await worker.fetch(new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo'), makeEnv({ WEBHOOK_SECRET: 'segredo' }))
  assert.equal(res.status, 405)
})

test('ataque: webhook com segredo certo mas sem o hottok da Hotmart é recusado quando o hottok está configurado', async () => {
  const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'PURCHASE_APPROVED', data: {} }),
  })
  const res = await worker.fetch(req, makeEnv({ WEBHOOK_SECRET: 'segredo', HOTMART_HOTTOK: 'hottok-real' }))
  assert.equal(res.status, 401)
})

test('hottok: com 2 contas Hotmart cadastradas, o hottok da segunda conta é aceito', async () => {
  const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HOTMART-HOTTOK': 'hottok-conta-b' },
    body: JSON.stringify({ event: 'PURCHASE_APPROVED', data: {} }),
  })
  const res = await worker.fetch(req, makeEnv({ WEBHOOK_SECRET: 'segredo', HOTMART_HOTTOK: 'hottok-conta-a, hottok-conta-b' }))
  assert.notEqual(res.status, 401)
})

test('ataque: com 2 hottoks cadastrados, um hottok inventado continua recusado', async () => {
  const req = new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HOTMART-HOTTOK': 'hottok-conta' },
    body: JSON.stringify({ event: 'PURCHASE_APPROVED', data: {} }),
  })
  const res = await worker.fetch(req, makeEnv({ WEBHOOK_SECRET: 'segredo', HOTMART_HOTTOK: 'hottok-conta-a,hottok-conta-b' }))
  assert.equal(res.status, 401)
})

test('POST /collect de robô (meta-externalads) NÃO vai pro Facebook, NÃO grava no KV e só avisa o painel', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }) }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json', 'User-Agent': 'meta-externalads/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'robo1', url: 'https://minhalp.com.br/', new_session: true }),
    })
    const res = await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)
    assert.equal(res.status, 200)
    assert.equal((await res.json()).ignored, 'bot')
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0)
    assert.equal(env.SESSIONS._store.size, 0)
    const ingest = calls.filter(c => c.url.includes('/api/track/events/ingest'))
    assert.equal(ingest.length, 1)
    assert.equal(JSON.parse(ingest[0].init.body).user_agent.startsWith('meta-externalads'), true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /collect de celular Cubot (gente real) continua indo pro Facebook', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }) }
  try {
    const env = makeEnv()
    const req = new Request('https://sinal.teste.com/collect', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; KINGKONG STAR 2) AppleWebKit/537.36 Instagram 448.0 Android (34/14; CUBOT; KINGKONG STAR 2)' },
      body: JSON.stringify({ event_name: 'PageView', session_id: 'gente1', url: 'https://minhalp.com.br/', new_session: true }),
    })
    const res = await worker.fetch(req, env)
    assert.equal(res.status, 200)
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1)
    assert.ok(env.SESSIONS._store.has('sid:gente1'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /monitor de robô é ignorado', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }) }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    const req = new Request('https://sinal.teste.com/monitor', {
      method: 'POST',
      headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)' },
      body: JSON.stringify({ event_name: 'InitiateCheckout', session_id: 's1' }),
    })
    const res = await worker.fetch(req, env, ctx)
    await Promise.all(ctx._tasks)
    assert.equal(res.status, 200)
    assert.equal(calls.length, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('GET /t.js sai antes de carregar o pixel quando é robô', async () => {
  const env = makeEnv({ PIXEL_IDS_JSON: JSON.stringify(['111']) })
  const res = await worker.fetch(new Request('https://sinal.teste.com/t.js'), env)
  const js = await res.text()
  assert.match(js, /navigator\.webdriver/)
  assert.ok(js.indexOf("fbq('init'") > 0)
  assert.ok(js.indexOf('navigator.webdriver') < js.indexOf("fbq('init'"))
})


// ---- recuperação de visita perdida (pressel com botão em JS no iPhone, 22/11/2026) ----
function reqColeta(body, ua = 'Mozilla/5.0 (iPhone) FBAN/FBIOS', ip = '203.0.113.7') {
  return new Request('https://sinal.teste.com/collect', {
    method: 'POST',
    headers: { Origin: 'https://minhalp.com.br', 'Content-Type': 'application/json', 'User-Agent': ua, 'CF-Connecting-IP': ip },
    body: JSON.stringify(body),
  })
}
const UTM_PRESSEL = { utm_source: 'facebook', utm_campaign: '[IT] PRESSEL|123', utm_medium: 'IT 30+|456', utm_content: 'IT-MAIO1|789', utm_term: 'Facebook_Mobile_Reels' }

test('recuperação: página 2 sem cookie (visita nova sem UTM/fbc) herda a origem da pressel do mesmo aparelho, e a venda vai pra Meta com fbc', async () => {
  const originalFetch = globalThis.fetch
  const metaBodies = []
  const ingest = []
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('graph.facebook.com')) metaBodies.push(JSON.parse(init.body))
    if (String(url).includes('/ingest')) ingest.push(JSON.parse(init.body))
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnvWithIngest()
    const ctx = makeCtx()
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'pressel1', url: 'https://minhalp.com.br/pr/?fbclid=abc', new_session: true, fbc: 'fb.1.1.abc', fbp: 'fb.1.1.111', utm: UTM_PRESSEL }), env, ctx)
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'pagina2', url: 'https://minhalp.com.br/bienvenido/', new_session: true, fbp: 'fb.1.2.222', utm: {} }), env, ctx)
    await Promise.all(ctx._tasks)
    const salva = JSON.parse(env.SESSIONS._store.get('sid:pagina2'))
    assert.equal(salva.fbc, 'fb.1.1.abc')
    assert.equal(salva.utm.utm_campaign, '[IT] PRESSEL|123')
    assert.equal(salva.recuperada_de, 'pressel1')
    const ev2 = ingest.find(e => e.session_id === 'pagina2')
    assert.equal(ev2.utm_campaign, '[IT] PRESSEL|123')
    assert.equal(ev2.fbc, 'fb.1.1.abc')
    assert.equal(ev2.recuperada_de, 'pressel1')
    // o PageView da página 2 já vai pra Meta com o fbc do clique
    assert.equal(metaBodies[metaBodies.length - 1].data[0].user_data.fbc, 'fb.1.1.abc')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('recuperação: NÃO herda quando duas visitas diferentes com origem vieram do mesmo aparelho/internet nos 30 min (ambíguo)', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnvWithIngest()
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'a1', url: 'https://minhalp.com.br/pr/', new_session: true, fbc: 'fb.1.1.aaa', utm: UTM_PRESSEL }), env, makeCtx())
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'b1', url: 'https://minhalp.com.br/pr/', new_session: true, fbc: 'fb.1.1.bbb', utm: UTM_PRESSEL }), env, makeCtx())
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'c1', url: 'https://minhalp.com.br/bienvenido/', new_session: true, utm: {} }), env, makeCtx())
    const salva = JSON.parse(env.SESSIONS._store.get('sid:c1'))
    assert.equal(salva.fbc, null)
    assert.equal(salva.recuperada_de, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('recuperação: NÃO herda de outro aparelho (navegador diferente na mesma internet)', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 200 })
  try {
    const env = makeEnvWithIngest()
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'x1', url: 'https://minhalp.com.br/pr/', new_session: true, fbc: 'fb.1.1.xxx', utm: UTM_PRESSEL }, 'Mozilla/5.0 (Android 14) Instagram'), env, makeCtx())
    await worker.fetch(reqColeta({ event_name: 'PageView', session_id: 'y1', url: 'https://minhalp.com.br/bienvenido/', new_session: true, utm: {} }, 'Mozilla/5.0 (iPhone) FBAN/FBIOS'), env, makeCtx())
    const salva = JSON.parse(env.SESSIONS._store.get('sid:y1'))
    assert.equal(salva.fbc, null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('webhook da Hotmart: renovação de assinatura (recurrence_number 2+) não vai pro Meta, primeiro pagamento vai', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status: 200 })
  }
  try {
    const env = makeEnv()
    await env.SESSIONS.put('sid:sess-ass', JSON.stringify({ fbp: 'fb.1.444', fbc: null, ip: '1.2.3.4', userAgent: 'ua' }))
    const venda = (tx, rec) => new Request('https://sinal.teste.com/webhook/hotmart?secret=segredo123', {
      method: 'POST',
      body: JSON.stringify({ event: 'PURCHASE_APPROVED', data: { buyer: { name: 'Ana Souza', email: 'ana@exemplo.com' }, purchase: { transaction: tx, recurrence_number: rec, price: { value: 19.9, currency_value: 'USD' }, origin: { sck: 'sess-ass' } } } }),
    })
    await worker.fetch(venda('HPR2', 2), env)
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0)
    await worker.fetch(venda('HPR1', 1), env)
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})
