import { sha256Hex } from './hash.js'
import { WORKER_VERSION } from './version.js'
import { buildSnippet } from './snippet.js'
import { normalizePhone, resolveBuyerCountry } from './phone.js'
import { isBotRequest, isSuspeitoSemAnuncio, veioDeAnuncio, DATACENTER_ASNS, minChromeAtual } from './bots.js'
import { buscarOrigemDoAparelho, ligarEmailAVisita, registrarOrigemDoAparelho, temOrigem } from './recover.js'


function json(data, status = 200, extraHeaders) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...extraHeaders } })
}

function parseEnvJson(raw, fallback) {
  try { return raw ? JSON.parse(raw) : fallback } catch { return fallback }
}

// O /collect é chamado via fetch com Content-Type application/json pra outro
// domínio — pro navegador isso conta como requisição "não-simples" e ele
// manda um preflight OPTIONS antes. Sem responder esse preflight com os
// cabeçalhos certos, o navegador cancela o POST de verdade silenciosamente
// (sem erro nenhum no console) — foi exatamente isso que impedia os eventos
// de chegar, mesmo depois da URL do COLLECT_URL já estar correta.
function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || ''
  return {
    'Access-Control-Allow-Origin': isOriginAllowed(request, env) ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  }
}

function handleSnippet(request, env) {
  const triggers = parseEnvJson(env.TRIGGERS_JSON, [])
  const checkoutDomains = parseEnvJson(env.CHECKOUT_DOMAINS_JSON, [])
  const sessionTtlDays = Number(env.SESSION_TTL_DAYS) || 7
  const workerOrigin = new URL(request.url).origin
  const pixelIds = parseEnvJson(env.PIXEL_IDS_JSON, [])
  const purchaseProductIds = parseEnvJson(env.PURCHASE_PRODUCT_IDS_JSON, [])
  const datacenter = DATACENTER_ASNS.has(Number(request.cf?.asn))
  const body = buildSnippet({ sessionTtlDays, triggers, checkoutDomains, workerOrigin, pixelIds, defaultContentId: purchaseProductIds[0] || null, datacenter, minChrome: minChromeAtual() })
  return new Response(body, {
    headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'private, max-age=300' },
  })
}

export function hostFromOrigin(value) {
  try { return new URL(value).hostname.toLowerCase() } catch { return '' }
}

// Segurança: antes era "a origem contém o domínio", o que deixava passar
// cliente.com.site-do-atacante.net. Agora o host tem que ser exatamente o
// domínio cadastrado ou um subdomínio dele. Sem domínio cadastrado, nega.
export function isHostAllowed(host, domains) {
  if (!host || !Array.isArray(domains) || domains.length === 0) return false
  return domains.some(raw => {
    const d = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')
    if (!d) return false
    return host === d || host.endsWith('.' + d)
  })
}

function isOriginAllowed(request, env) {
  const domains = parseEnvJson(env.DOMAINS_JSON, [])
  const origin = request.headers.get('Origin') || request.headers.get('Referer') || ''
  return isHostAllowed(hostFromOrigin(origin), domains)
}

// Eventos que o navegador pode mandar: os padrão do script + os que o próprio
// cliente configurou nos gatilhos. Qualquer outro nome (ex: um Purchase
// forjado via curl) é recusado, a venda de verdade vem só pelo webhook.
const BASE_BROWSER_EVENTS = ['PageView', 'ViewContent', 'InitiateCheckout', 'AddToCart', 'Lead']
export function allowedBrowserEvents(env) {
  const triggers = parseEnvJson(env.TRIGGERS_JSON, [])
  return new Set([...BASE_BROWSER_EVENTS, ...triggers.map(t => t && t.meta_event).filter(Boolean)])
}

const MAX_BODY_BYTES = 16 * 1024
async function readJsonCapped(request) {
  const len = Number(request.headers.get('Content-Length') || 0)
  if (len > MAX_BODY_BYTES) return null
  const text = await request.text().catch(() => '')
  if (!text || text.length > MAX_BODY_BYTES) return null
  try { return JSON.parse(text) } catch { return null }
}

// Comparação que não vaza, pelo tempo de resposta, quantos caracteres batem.
export async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const enc = new TextEncoder()
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ])
  const x = new Uint8Array(ha), y = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

// Cloudflare já entrega a geolocalização do visitante de graça em toda
// requisição (request.cf) — não precisa de serviço externo. Os campos
// ct/st/zp/country do advanced matching da Meta precisam vir hasheados
// (igual email/telefone), por isso essa função já devolve tudo pronto pra
// entrar no user_data.
async function buildGeoUserData(geo) {
  if (!geo) return {}
  const result = {}
  if (geo.city) result.ct = await sha256Hex(String(geo.city).replace(/[^a-zA-Z]/g, ''))
  if (geo.region) result.st = await sha256Hex(geo.region)
  if (geo.postalCode) result.zp = await sha256Hex(geo.postalCode)
  if (geo.country) result.country = await sha256Hex(geo.country)
  return result
}

function extractGeo(request) {
  const cf = request.cf || {}
  return {
    city: cf.city || null,
    region: cf.regionCode || cf.region || null,
    country: cf.country || null,
    postalCode: cf.postalCode || null,
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Até 3 tentativas — mas só quando faz sentido tentar de novo. Erro 4xx (token
// revogado, payload rejeitado) vai falhar do mesmo jeito numa 2ª tentativa, então
// desiste na hora; só erro de rede ou 5xx (instabilidade passageira da própria
// Meta) justifica insistir. Isso existe porque uma venda que falha aqui e a
// gente só loga (sem re-tentar) é uma venda perdida pra sempre do lado da Meta,
// sem nenhum aviso — o dado real de compra na Hotmart não muda, só o que
// manda/não manda pra Meta.
async function sendToMeta({ pixelId, capiToken, testEventCode, eventName, eventId, eventTime, eventSourceUrl, userData, customData }) {
  const payload = {
    data: [{
      event_name: eventName,
      event_time: eventTime || Math.floor(Date.now() / 1000),
      event_id: eventId,
      event_source_url: eventSourceUrl,
      action_source: 'website',
      user_data: userData,
      custom_data: customData || {},
    }],
  }
  if (testEventCode) payload.test_event_code = testEventCode

  const url = `https://graph.facebook.com/v20.0/${pixelId}/events?access_token=${encodeURIComponent(capiToken)}`
  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (res.ok) return true
      const text = await res.text()
      const isRetryable = res.status >= 500
      if (!isRetryable || attempt === maxAttempts) {
        console.error(`[Rastreamento] pixel ${pixelId} evento ${eventName} falhou (tentativa ${attempt}/${maxAttempts}): ${res.status} ${text}`)
        return false
      }
    } catch (err) {
      if (attempt === maxAttempts) {
        console.error(`[Rastreamento] pixel ${pixelId} evento ${eventName} falhou de rede (tentativa ${attempt}/${maxAttempts}):`, err)
        return false
      }
    }
    await sleep(200 * attempt)
  }
  return false
}

// Manda um resumo do evento pro nosso dashboard (tela de diagnóstico/Etapa 4).
// Nunca usa a service role key — só o secret de ingestão dessa instalação,
// que só autoriza gravar eventos dela mesma. Roda em segundo plano via
// ctx.waitUntil (não atrasa a resposta) e nunca derruba o fluxo principal —
// se faltar INGEST_URL/INGEST_SECRET (deploy antigo) ou a chamada falhar, só
// loga quando o diagnóstico está ativo.
function sendToIngest(ctx, env, event) {
  if (!env.INGEST_URL || !env.INGEST_SECRET || !env.INSTALLATION_ID) return
  const task = fetch(env.INGEST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installation_id: env.INSTALLATION_ID, secret: env.INGEST_SECRET, ...event }),
  }).catch(err => {
    if (env.DIAGNOSTICO_ATIVO === 'true') {
      console.error('[Rastreamento] falha ao enviar pro ingest (não afeta o envio à Meta):', err)
    }
  })
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task)
}

async function handleCollect(request, env, ctx) {
  const cors = corsHeaders(request, env)
  if (!isOriginAllowed(request, env)) return json({ error: 'origin not allowed' }, 403, cors)

  const body = await readJsonCapped(request)
  if (!body || !body.event_name || !body.session_id) return json({ error: 'invalid payload' }, 400, cors)
  if (typeof body.event_name !== 'string' || !allowedBrowserEvents(env).has(body.event_name)) {
    return json({ error: 'event not allowed' }, 400, cors)
  }
  if (typeof body.session_id !== 'string' || body.session_id.length > 128) return json({ error: 'invalid payload' }, 400, cors)

  const pixels = parseEnvJson(env.PIXELS_JSON, [])
  if (pixels.length === 0) return json({ error: 'no pixels configured' }, 500, cors)

  const ip = request.headers.get('CF-Connecting-IP') || ''
  const userAgent = request.headers.get('User-Agent') || ''
  const geo = extractGeo(request)

  // Robô (verificador de anúncios da Meta, Google, Ahrefs...): não manda pro
  // Facebook e não grava sessão no KV (cada gravação conta no limite da
  // Cloudflare). Só avisa o painel, que mostra quantos robôs foram ignorados.
  // Servidor ou Chrome muito velho, sem clique em anúncio: também é robô (ver bots.js).
  const suspeito = isSuspeitoSemAnuncio({ asn: request.cf?.asn, userAgent, adClick: veioDeAnuncio({ url: body.url, fbc: body.fbc, utm: body.utm, ref: body.ref }) })
  if (isBotRequest(userAgent, ip) || suspeito) {
    const utmBot = body.utm || {}
    sendToIngest(ctx, env, {
      event_name: body.event_name,
      source: 'capi',
      capi_send_ok: null,
      ip,
      session_id: body.session_id,
      session_hit: false,
      geo_city: geo.city,
      geo_region: geo.region,
      geo_country: geo.country,
      geo_postal_code: geo.postalCode,
      user_agent: userAgent,
      url: body.url || null,
      utm_source: utmBot.utm_source || null,
      utm_campaign: utmBot.utm_campaign || null,
    })
    return json({ ok: true, ignored: 'bot' }, 200, cors)
  }

  // Pro PageView, o script já manda um event_id gerado no navegador — é o
  // mesmo ID que ele usa pra disparar o pixel nativo da Meta (fbq), fazendo
  // a Meta fundir os dois em 1 evento só em vez de contar em dobro. Só cai
  // no ID gerado aqui quando o cliente não mandou nenhum.
  const eventId = body.event_id || `${body.session_id}:${body.event_name}:${Math.floor(Date.now() / 60000)}`

  const sessionEnrichment = env.SESSION_ENRICHMENT_ENABLED === 'true'
  // Visita que herdou a origem de outra visita do mesmo aparelho (recover.js)
  let recuperadaDe = null
  if (sessionEnrichment && env.SESSIONS) {
    // Uma falha aqui (ex: cota de gravação do KV estourada) nunca pode impedir
    // o envio do evento principal pra Meta — por isso fica isolada num try/catch
    // próprio, só logada quando o diagnóstico está ativo.
    try {
      const ttlSeconds = (Number(env.SESSION_TTL_DAYS) || 7) * 86400
      const sessionKey = `sid:${body.session_id}`

      // fbclid só existe na URL da página em que o clique do anúncio aterrissou
      // — se essa não for a 1ª página da sessão (ex: interstitial/redirect antes
      // da LP de verdade), a sessão gravada na 1ª chamada nunca tem fbc, pra
      // sempre. Por isso, quando NÃO é a 1ª chamada, lê o que já tá salvo e
      // só regrava se achou um fbc novo que a sessão salva ainda não tinha —
      // mantém o gasto de gravação do KV baixo (no máximo +1 gravação por
      // sessão, só quando faz diferença de verdade), em vez de gravar sempre.
      let existing = null
      if (!body.new_session) {
        const stored = await env.SESSIONS.get(sessionKey)
        if (stored) existing = JSON.parse(stored)
      }

      const sessionData = {
        fbp: body.fbp || existing?.fbp || null,
        fbc: body.fbc || existing?.fbc || null,
        ip: existing?.ip || ip,
        userAgent: existing?.userAgent || userAgent,
        geo: existing?.geo || geo,
        url: existing?.url || body.url || null,
        utm: existing?.utm || body.utm || null,
        src: existing?.src || body.src || null,
      }

      // Visita sem origem de anúncio (sem fbc e sem UTM): herda a da visita
      // do mesmo aparelho nos últimos 30 min, se houver uma só. Caso real:
      // pressel com botão em JS no iPhone apagava os cookies na troca de página.
      let herdou = false
      if (existing?.recuperada_de) recuperadaDe = existing.recuperada_de
      if (!temOrigem(sessionData)) {
        const achada = await buscarOrigemDoAparelho(env.SESSIONS, { ip, userAgent, sessionId: body.session_id })
        if (achada) {
          const d = achada.data
          sessionData.fbc = d.fbc || sessionData.fbc
          sessionData.fbp = d.fbp || sessionData.fbp
          sessionData.utm = d.utm || sessionData.utm
          sessionData.src = sessionData.src || d.src || null
          sessionData.recuperada_de = achada.sid
          recuperadaDe = achada.sid
          herdou = true
        }
      }
      // Eventos seguintes da mesma visita (outra página, checkout): levam o
      // fbc/UTM que a visita já tem, mesmo que a página atual não tenha mais.
      if (!body.fbc && sessionData.fbc) body.fbc = sessionData.fbc
      if (!body.fbp && sessionData.fbp) body.fbp = sessionData.fbp
      if (!temOrigem({ utm: body.utm }) && sessionData.utm) body.utm = sessionData.utm
      if (!body.src && sessionData.src) body.src = sessionData.src

      const shouldWrite = body.new_session || herdou || !existing || (existing && !existing.fbc && body.fbc)
      if (shouldWrite) {
        await env.SESSIONS.put(sessionKey, JSON.stringify(sessionData), { expirationTtl: ttlSeconds })
        if (!herdou && temOrigem(sessionData)) {
          await registrarOrigemDoAparelho(env.SESSIONS, { ip, userAgent, sessionId: body.session_id, data: sessionData })
        }
      }

      const email = body.params && body.params.email
      if (email && typeof email === 'string' && email.length <= 254) {
        const emailHash = await sha256Hex(email)
        const emailKey = `email:${emailHash}`
        // Grava só se ainda não existe: senão bastaria mandar o e-mail de
        // outra pessoa com o seu fbc pra roubar a atribuição da compra dela.
        const already = await env.SESSIONS.get(emailKey)
        if (!already) await env.SESSIONS.put(emailKey, JSON.stringify(sessionData), { expirationTtl: ttlSeconds })
      }
    } catch (err) {
      if (env.DIAGNOSTICO_ATIVO === 'true') {
        console.error('[Rastreamento] falha ao gravar sessão no KV (evento seguiu normalmente):', err)
      }
    }
  }

  const userData = { client_ip_address: ip, client_user_agent: userAgent, ...(await buildGeoUserData(geo)) }
  if (body.fbp) userData.fbp = body.fbp
  if (body.fbc) userData.fbc = body.fbc

  // O gatilho form_submit já captura email/telefone/nome na hora do envio —
  // antes isso só ia pro custom_data (a Meta não usa esse campo pra casar
  // identidade). Hasheando aqui e colocando no user_data (mesmos campos que
  // o webhook de Purchase já usa: em/fn/ln/ph/external_id), o evento de Lead
  // ganha o mesmo nível de correspondência avançada, sem depender de cruzar
  // sessão depois. Remove do custom_data pra não mandar o dado cru 2x.
  const customData = { ...(body.params || {}) }
  if (customData.email) {
    userData.em = await sha256Hex(customData.email)
    userData.external_id = userData.em
    delete customData.email
  }
  if (customData.nome) {
    const [firstName, ...rest] = String(customData.nome).trim().split(/\s+/)
    if (firstName) userData.fn = await sha256Hex(firstName)
    if (rest.length) userData.ln = await sha256Hex(rest.join(' '))
    delete customData.nome
  }
  if (customData.phone) {
    const normalizedPhone = normalizePhone(customData.phone, geo.country)
    if (normalizedPhone) userData.ph = await sha256Hex(normalizedPhone)
    delete customData.phone
  }

  const results = await Promise.all(pixels.map(pixel => sendToMeta({
    pixelId: pixel.pixel_id,
    capiToken: pixel.capi_token,
    testEventCode: pixel.test_event_code,
    eventName: body.event_name,
    eventId,
    eventSourceUrl: body.url,
    userData,
    customData,
  })))
  const capiSendOk = results.length > 0 && results.every(Boolean)

  if (env.DIAGNOSTICO_ATIVO === 'true') {
    console.log('[Rastreamento] /collect', { event: body.event_name, session_id: body.session_id, resultados: results })
  }

  const utm = body.utm || {}
  sendToIngest(ctx, env, {
    event_name: body.event_name,
    source: 'capi',
    event_id: eventId,
    capi_send_ok: capiSendOk,
    fbp: body.fbp || null,
    fbc: body.fbc || null,
    ip,
    session_id: body.session_id,
    session_hit: false,
    geo_city: geo.city,
    geo_region: geo.region,
    geo_country: geo.country,
    geo_postal_code: geo.postalCode,
    user_agent: userAgent,
    url: body.url || null,
    utm_source: utm.utm_source || null,
    utm_medium: utm.utm_medium || null,
    utm_campaign: utm.utm_campaign || null,
    utm_content: utm.utm_content || null,
    utm_term: utm.utm_term || null,
    src: body.src || null,
    recuperada_de: recuperadaDe,
    raw_payload: env.DIAGNOSTICO_ATIVO === 'true' ? body : null,
  })

  return json({ ok: true }, 200, cors)
}

// Rota só de MONITORAMENTO — nunca chama sendToMeta, só avisa o nosso
// próprio painel (source: 'pixel'). Usada pelo clique em link de checkout,
// pra dar uma ideia aproximada de quantos InitiateCheckout deveriam estar
// acontecendo, comparável com o que a Hotmart já manda direto pra Meta pelo
// pixel nativo dela — sem nenhum risco de duplicar o envio à Meta, porque
// essa rota literalmente não tem código nenhum que fale com a Meta.
async function handleMonitor(request, env, ctx) {
  const cors = corsHeaders(request, env)
  if (!isOriginAllowed(request, env)) return json({ error: 'origin not allowed' }, 403, cors)

  const body = await readJsonCapped(request)
  if (!body || !body.event_name || !body.session_id) return json({ error: 'invalid payload' }, 400, cors)
  if (typeof body.event_name !== 'string' || body.event_name.length > 64) return json({ error: 'invalid payload' }, 400, cors)

  const ip = request.headers.get('CF-Connecting-IP') || ''
  const geo = extractGeo(request)
  if (isBotRequest(request.headers.get('User-Agent') || '', ip)) return json({ ok: true, ignored: 'bot' }, 200, cors)

  sendToIngest(ctx, env, {
    event_name: body.event_name,
    source: 'pixel',
    ip,
    session_id: body.session_id,
    session_hit: false,
    geo_city: geo.city,
    geo_region: geo.region,
    geo_country: geo.country,
    geo_postal_code: geo.postalCode,
    url: body.url || null,
  })

  return json({ ok: true }, 200, cors)
}

// Roda em segundo plano: uma falha aqui nunca atrasa nem derruba o webhook.
function ligarEmailDoAviso(ctx, env, email, sck) {
  if (!env.SESSIONS || !email || !sck) return
  const ttlSeconds = (Number(env.SESSION_TTL_DAYS) || 7) * 86400
  ctx.waitUntil(ligarEmailAVisita(env.SESSIONS, { email, sck, ttlSeconds }).catch(err => {
    if (env.DIAGNOSTICO_ATIVO === 'true') console.error('[Rastreamento] falha ao ligar e-mail à visita:', err)
  }))
}

async function handleHotmartWebhook(request, env, ctx) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const url = new URL(request.url)
  if (!(await safeEqual(url.searchParams.get('secret') || '', env.WEBHOOK_SECRET || ''))) return json({ error: 'unauthorized' }, 401)
  // Segundo fator: o "hottok" que a Hotmart manda no cabeçalho de todo
  // webhook. Quando o cliente cadastrou o dele, sem ele a venda é recusada,
  // mesmo que alguém tenha descoberto a URL.
  // Aceita mais de um hottok separado por vírgula: um mesmo funil pode ter
  // produtos em contas Hotmart diferentes (cada conta tem o seu hottok).
  const hottoks = String(env.HOTMART_HOTTOK || '').split(',').map(h => h.trim()).filter(Boolean)
  const sentHottok = request.headers.get('X-HOTMART-HOTTOK') || ''
  let hottokOk = hottoks.length === 0
  for (const h of hottoks) if (await safeEqual(sentHottok, h)) hottokOk = true
  if (!hottokOk) {
    return json({ error: 'unauthorized' }, 401)
  }

  const body = await readJsonCapped(request)
  // Avisos antes da compra (abandono, aguardando pagamento, expirada...) ligam
  // o e-mail à visita: a compra do pop-up de desconto chega sem sck e acha a
  // visita pelo e-mail (recover.js).
  if (body && body.event !== 'PURCHASE_APPROVED') ligarEmailDoAviso(ctx, env, body?.data?.buyer?.email, body?.data?.purchase?.origin?.sck || body?.data?.origin?.sck || body?.data?.sck)
  if (!body || body.event !== 'PURCHASE_APPROVED') return json({ ok: true, ignored: true })

  const buyer = body.data?.buyer || {}
  const purchase = body.data?.purchase || {}
  const product = body.data?.product || {}
  // O mapa de DDI (normalizePhone) usa sigla ISO ("FR"), mas
  // buyer.address.country vem por extenso ("France") — tem que ser o
  // country_iso, senão a busca do DDI nunca bate e o telefone sai sem
  // prefixo pra ninguém.
  const platformCountry = buyer.address?.country_iso || null

  const pixels = parseEnvJson(env.PIXELS_JSON, [])
  if (pixels.length === 0) return json({ error: 'no pixels configured' }, 500)

  // O webhook da Hotmart é por PRODUTO, não por domínio/pixel/campanha — se
  // o mesmo produto também é vendido por outro pixel/campanha fora desse
  // funil, a Hotmart chama esse mesmo webhook pra QUALQUER venda aprovada
  // do produto. Quando REQUIRE_TRACKER_SRC está ligado, só manda pra Meta
  // as vendas cujo "src" tem o sufixo "-tracker" que o nosso próprio script
  // colou no link de checkout — o resto ainda aparece no painel (fica
  // registrado), só não vai pra Meta, pra não atribuir errado.
  const requireTrackerSrc = env.REQUIRE_TRACKER_SRC === 'true'
  const rawSrc = purchase?.origin?.src || null
  const srcTracked = !requireTrackerSrc || (typeof rawSrc === 'string' && rawSrc.toLowerCase().includes('tracker'))

  // Um funil costuma ter produto principal + order bumps/upsells na Hotmart —
  // cada um com o seu próprio product.id, mas todos usando o MESMO checkout/
  // webhook. Sem esse filtro, comprar o funil inteiro virava vários Purchase
  // separados na Meta (um por produto), inflando/distorcendo a otimização.
  // Configurável por instalação: lista vazia = manda tudo (comportamento
  // antigo, continua valendo pra quem não configurou nada ainda).
  const purchaseProductIds = parseEnvJson(env.PURCHASE_PRODUCT_IDS_JSON, [])
  // Renovação de assinatura (recurrence_number 2+) chega como PURCHASE_APPROVED
  // igual venda nova: conta no painel, mas nunca vai pra Meta.
  const renovacao = Number(purchase.recurrence_number) > 1
  const productAllowedForMeta = !renovacao && (purchaseProductIds.length === 0 || (product.id != null && purchaseProductIds.includes(String(product.id))))

  const userData = {}
  if (buyer.email) userData.em = await sha256Hex(buyer.email)
  // Hotmart já manda o nome separado (first_name/last_name) — usar isso é
  // mais confiável que quebrar buyer.name no primeiro espaço, e a Meta
  // recomenda mandar sobrenome (ln) também, não só o primeiro nome.
  const firstName = buyer.first_name || String(buyer.name || '').split(' ')[0]
  if (firstName) userData.fn = await sha256Hex(firstName)
  if (buyer.last_name) userData.ln = await sha256Hex(buyer.last_name)
  // external_id devia ser um identificador estável do cliente — o CPF
  // (buyer.document) só existe pra comprador brasileiro; pra o resto do
  // mundo (a maioria do público francês/internacional) vem vazio. Nesse
  // caso, usa o e-mail com hash como external_id também (a Meta permite
  // repetir o mesmo identificador em campos diferentes) em vez de deixar
  // o campo inteiro de fora.
  if (buyer.document) userData.external_id = await sha256Hex(buyer.document)
  else if (buyer.email) userData.external_id = await sha256Hex(buyer.email)

  const sessionEnrichment = env.SESSION_ENRICHMENT_ENABLED === 'true'
  let sessionHit = false
  let matchedSessionId = null
  let matchedSession = null
  let compraRecuperadaDe = null
  if (sessionEnrichment && env.SESSIONS) {
    // Uma falha aqui (ex: KV fora do ar) nunca pode impedir o envio do
    // Purchase — nesse caso ele só sai sem o bônus de fbp/fbc/geo.
    try {
      let session = null

      // Preferência 1: o "sck" que o script anexou no link de checkout —
      // cruza direto pelo session_id, funciona mesmo sem formulário de e-mail
      // antes do checkout.
      const origin = purchase?.origin
      const sck = origin && typeof origin === 'object' ? origin.sck : null
      if (sck) {
        const stored = await env.SESSIONS.get(`sid:${sck}`)
        if (stored) { session = JSON.parse(stored); matchedSessionId = sck }
      }

      // Preferência 2 (melhor esforço): se não achou pelo sck, tenta pelo
      // e-mail — só funciona se algum gatilho de formulário tiver capturado
      // o e-mail antes do checkout.
      if (!session && buyer.email) {
        const emailHash = await sha256Hex(buyer.email)
        const stored = await env.SESSIONS.get(`email:${emailHash}`)
        if (stored) session = JSON.parse(stored)
      }

      // Visita achada, mas sem origem de anúncio: antes de mandar pra Meta,
      // tenta completar com a visita do mesmo aparelho (recover.js).
      if (session && session.recuperada_de) compraRecuperadaDe = session.recuperada_de
      if (session && !temOrigem(session) && session.ip && session.userAgent) {
        const achada = await buscarOrigemDoAparelho(env.SESSIONS, { ip: session.ip, userAgent: session.userAgent, sessionId: matchedSessionId })
        if (achada) {
          session = { ...session, fbc: achada.data.fbc || session.fbc, fbp: achada.data.fbp || session.fbp, utm: achada.data.utm || session.utm, src: session.src || achada.data.src }
          compraRecuperadaDe = achada.sid
        }
      }

      if (session) {
        sessionHit = true
        matchedSession = session
        if (session.fbp) userData.fbp = session.fbp
        if (session.fbc) userData.fbc = session.fbc
        if (session.ip) userData.client_ip_address = session.ip
        if (session.userAgent) userData.client_user_agent = session.userAgent
        Object.assign(userData, await buildGeoUserData(session.geo))
      }
    } catch (err) {
      if (env.DIAGNOSTICO_ATIVO === 'true') {
        console.error('[Rastreamento] falha ao ler sessão do KV (Purchase seguiu sem o cruzamento):', err)
      }
    }
  }

  // Achar a sessão (sck) é uma prova de origem mais forte do que o "src" cru
  // que a Hotmart devolve: prova que esse comprador passou pela NOSSA página
  // rastreada antes de comprar (tem fbp/fbc reais cruzados). Achado real:
  // vendas com sessão cruzada perfeita (fbp+fbc+UTMs completos) estavam
  // caindo em "não trackeada" só porque a Hotmart devolveu origin.src vazio
  // pra aquele checkout específico — o "-tracker" nunca chega a existir se o
  // link de checkout daquela página não tinha um "src" prévio pra decorar. Sem
  // isso, sessionHit (calculado só depois desse ponto) nunca influenciava
  // isTrackedSale, e vendas de anúncio de verdade paravam de ir pra Meta.
  const isTrackedSale = (srcTracked || sessionHit) && productAllowedForMeta

  // Reforço: fbp/fbc que o próprio script já colou direto no link de checkout
  // (não dependem do cruzamento por "sck" ter funcionado). Cobre o caso de
  // bloqueador de anúncio/privacidade que deixa o link ser decorado (é só DOM,
  // sem rede) mas impede a chamada que salva a sessão no KV — nesse caso o sck
  // não acha nada, mas fbp/fbc ainda chegam por aqui. Só preenche o que a
  // sessão não trouxe, nunca sobrescreve um valor já cruzado.
  const originFallback = purchase?.origin
  if (originFallback && typeof originFallback === 'object') {
    if (!userData.fbp && originFallback.fbp) userData.fbp = originFallback.fbp
    if (!userData.fbc && originFallback.fbc) userData.fbc = originFallback.fbc
  }

  // Endereço de cobrança da própria Hotmart, quando vem preenchido, é mais
  // preciso que geo por IP (que é só uma estimativa de localização, não o
  // endereço real) — sobrescreve só os campos que vierem preenchidos aqui,
  // sem mexer no que já veio da sessão (a Hotmart não expõe "estado" no
  // endereço do comprador, então "st" continua vindo só da sessão/IP).
  // País do comprador: a Hotmart pode mandar o país padrão do checkout
  // (mandou "Brasil" pra mexicano com IP e telefone do México, 15/11/2026).
  // Confere com o IP da visita e com o telefone antes de usar; o telefone só
  // é normalizado depois disso, pra não colar o DDI do país errado.
  const buyerCountry = resolveBuyerCountry({ platformCountry, ipCountry: matchedSession?.geo?.country, phone: buyer.checkout_phone })
  const countryFromPlatform = !!platformCountry && buyerCountry === String(platformCountry).toUpperCase()
  if (buyer.checkout_phone) {
    const normalizedPhone = normalizePhone(buyer.checkout_phone, buyerCountry)
    if (normalizedPhone) userData.ph = await sha256Hex(normalizedPhone)
  }
  const billingAddress = buyer.address || {}
  Object.assign(userData, await buildGeoUserData({
    city: countryFromPlatform ? billingAddress.city || null : null,
    postalCode: countryFromPlatform ? billingAddress.zipcode || null : null,
    country: buyerCountry,
  }))

  // event_time o mais próximo possível do momento real da aprovação (a
  // Hotmart manda em milissegundos) — melhor do que "agora", que é só a
  // hora em que o webhook chegou aqui (pode ter atraso de entrega).
  const eventTime = purchase.approved_date ? Math.floor(purchase.approved_date / 1000) : undefined

  const eventId = `purchase:${purchase.transaction}`
  let results = []
  let capiSendOk = null
  if (isTrackedSale) {
    results = await Promise.all(pixels.map(pixel => sendToMeta({
      pixelId: pixel.pixel_id,
      capiToken: pixel.capi_token,
      testEventCode: pixel.test_event_code,
      eventName: 'Purchase',
      eventId,
      eventTime,
      // A Hotmart não manda a URL de onde a compra saiu, mas a sessão
      // cruzada (via sck) sabe qual página o comprador visitou por último.
      eventSourceUrl: matchedSession?.url,
      userData,
      customData: {
        value: purchase.price?.value ?? 0,
        currency: purchase.price?.currency_value ?? 'BRL',
        content_ids: product.id != null ? [String(product.id)] : undefined,
        content_name: product.name || undefined,
        content_type: 'product',
      },
    })))
    capiSendOk = results.length > 0 && results.every(Boolean)
  }

  if (env.DIAGNOSTICO_ATIVO === 'true') {
    if (isTrackedSale) {
      console.log('[Rastreamento] /webhook/hotmart', { transaction: purchase.transaction, resultados: results })
    } else {
      const motivo = !srcTracked ? 'src sem "-tracker", não é desse funil' : (renovacao ? 'renovação de assinatura' : 'produto fora da lista de produtos enviados pro Meta (order bump/upsell)')
      console.log(`[Rastreamento] /webhook/hotmart ignorado (${motivo}):`, { transaction: purchase.transaction, src: rawSrc, product_id: product.id })
    }
  }

  const matchedGeo = matchedSession?.geo || {}
  const matchedUtm = matchedSession?.utm || {}
  sendToIngest(ctx, env, {
    event_name: 'Purchase',
    source: isTrackedSale ? 'capi' : 'pixel',
    event_id: eventId,
    capi_send_ok: capiSendOk,
    fbp: userData.fbp || null,
    fbc: userData.fbc || null,
    ip: userData.client_ip_address || null,
    session_id: matchedSessionId,
    session_hit: sessionHit,
    recuperada_de: compraRecuperadaDe,
    geo_city: matchedGeo.city || null,
    geo_region: matchedGeo.region || null,
    geo_country: matchedGeo.country || null,
    geo_postal_code: matchedGeo.postalCode || null,
    user_agent: matchedSession?.userAgent || null,
    url: matchedSession?.url || null,
    utm_source: matchedUtm.utm_source || null,
    utm_medium: matchedUtm.utm_medium || null,
    utm_campaign: matchedUtm.utm_campaign || null,
    utm_content: matchedUtm.utm_content || null,
    utm_term: matchedUtm.utm_term || null,
    // Preferência 1: o "src" que a própria Hotmart manda no payload da compra
    // (mesma fonte que já alimenta vendas.origem) — mais confiável que o da
    // sessão, que depende do visitante ter passado pela página com o
    // parâmetro. Preferência 2: o que a sessão de navegação capturou.
    src: purchase?.origin?.src || matchedSession?.src || null,
    raw_payload: env.DIAGNOSTICO_ATIVO === 'true' ? body : null,
  })

  return json({ ok: true })
}

function handleHealth(env) {
  const pixels = parseEnvJson(env.PIXELS_JSON, [])
  return json({ ok: true, version: WORKER_VERSION, pixels: pixels.length })
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    try {
      if (url.pathname === '/t.js') return handleSnippet(request, env)
      if (url.pathname === '/collect' && request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(request, env) })
      }
      if (url.pathname === '/collect' && request.method === 'POST') return handleCollect(request, env, ctx)
      if (url.pathname === '/monitor' && request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(request, env) })
      }
      if (url.pathname === '/monitor' && request.method === 'POST') return handleMonitor(request, env, ctx)
      if (url.pathname === '/webhook/hotmart') return handleHotmartWebhook(request, env, ctx)
      if (url.pathname === '/health') return handleHealth(env)
      return json({ error: 'not found' }, 404)
    } catch (err) {
      console.error('[Rastreamento] erro não tratado:', err)
      return json({ error: 'internal error' }, 500)
    }
  },
}
