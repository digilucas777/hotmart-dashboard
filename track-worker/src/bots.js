// Robôs que abrem a página e rodam o script como se fossem visitantes: o
// verificador de anúncios da Meta (meta-externalads, facebookexternalhit),
// Google, Apple, Ahrefs, HubSpot, navegadores automáticos etc. Eles não podem
// virar PageView no Facebook nem gastar a cota de gravação do KV.
//
// Conferido com dados reais em 07/11/2026 (DashSpeed): 10 mil acessos de robô
// em 30 dias, 9.354 só do meta-externalads.
//  - "(?<!cu)bot": Cubot é marca de celular (gente real no Instagram).
//  - IP da Meta (rede AS32934): sempre robô, mesmo com navegador do app (ver
//    isBotRequest, mudado em 12/11/2026). Conferido em 11/11/2026:
//    585 sessões em 7 dias vindas da Meta com navegador de celular genérico
//    ("Android 10; K"), 1% de checkout e nenhuma venda: é o verificador de
//    anúncio da Meta disfarçado de celular, que gastava a cota do KV.
// A mesma lista existe no banco (track_is_bot, migration 102 do DashSpeed).
export const BOT_UA_PATTERN = '(?<!cu)bot|crawl|spider|slurp|facebookexternalhit|meta-external|facebookcatalog|headlesschrome|lighthouse|pingdom|hubspot|ahrefs|semrush|mj12|bytespider|googleother|google-inspectiontool|mediapartners|bingpreview|python-requests|curl/|wget/|go-http|axios/|node-fetch|phantomjs|puppeteer|playwright|selenium|scrapy'

const BOT_UA_RE = new RegExp(BOT_UA_PATTERN, 'i')

export function isBotUserAgent(userAgent) {
  return typeof userAgent === 'string' && userAgent !== '' && BOT_UA_RE.test(userAgent)
}

// Faixas de IP da Meta (AS32934). IPv6: 2a03:2880::/32 e 2620:0:1c00::/40.
const META_IPV4 = [
  ['31.13.24.0', 21], ['31.13.64.0', 18], ['45.64.40.0', 22], ['66.220.144.0', 20],
  ['69.63.176.0', 20], ['69.171.224.0', 19], ['74.119.76.0', 22], ['102.132.96.0', 20],
  ['103.4.96.0', 22], ['129.134.0.0', 16], ['147.75.208.0', 20], ['157.240.0.0', 16],
  ['163.70.128.0', 17], ['173.252.64.0', 18], ['179.60.192.0', 22], ['185.60.216.0', 22],
  ['185.89.216.0', 22], ['204.15.20.0', 22],
]
const ipv4Num = ip => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0)
const META_V4 = META_IPV4.map(([base, bits]) => [ipv4Num(base), 2 ** (32 - bits)])

export function isMetaInfraIp(ip) {
  if (typeof ip !== 'string' || ip === '') return false
  const v = ip.toLowerCase()
  if (v.includes(':')) return v.startsWith('2a03:2880:') || /^2620:0?:1c[0-9a-f]{2}:/.test(v)
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false
  const n = ipv4Num(v)
  return META_V4.some(([b, size]) => n >= b && n < b + size)
}

// Robô = user-agent de robô, ou qualquer acesso vindo da rede da Meta.
// Até a v1.7.1 o app do Instagram/Facebook (FBAN/FBIOS...) na rede da Meta passava
// como gente. Conferido em 12/11/2026: em 30 dias foram 78 sessões assim no DashSpeed,
// todas de data center da Meta (Prineville, Forest City, Luleå, Clonee...), 0 checkout
// e 0 venda: é o revisor de anúncio disfarçado de app (ex: iPad FBIOS/494). Gente de
// verdade no app usa a internet da operadora dela, nunca a rede da Meta.
export function isBotRequest(userAgent, ip) {
  if (isBotUserAgent(userAgent)) return true
  return isMetaInfraIp(ip)
}

// Visita de servidor (nuvem) em vez de internet de casa ou de celular: Amazon,
// Google Cloud, Azure, DigitalOcean... Conferido em 08/12/2026 (Iron Bench, domínio
// novo e sem tráfego): logo depois do certificado chegaram visitas da Amazon (Boardman)
// e de uma faixa de varredura com Chrome 117 (Glenview). Fica de fora a Cloudflare
// (WARP, app 1.1.1.1) e a rede principal do Google (tradutor), que gente real usa.
export const DATACENTER_ASNS = new Set([
  16509, 14618, 8987, // Amazon AWS
  396982, // Google Cloud
  8075, // Microsoft Azure
  14061, 63949, 20473, 16276, 24940, 51167, 31898, // DigitalOcean, Linode, Vultr, OVH, Hetzner, Contabo, Oracle
  45102, 37963, 132203, 12876, 60781, 9009, 36352, // Alibaba, Tencent, Scaleway, Leaseweb, M247, ColoCrossing
])

// Chrome de computador com 2 anos ou mais de atraso: ele se atualiza sozinho, então
// versão velha assim é quase sempre robô. Celular fica de fora (aparelho antigo é real).
export function minChromeAtual(agoraMs = Date.now()) {
  // Chrome 130 saiu em 15/10/2024 e sai uma versão nova a cada 4 semanas.
  return 130 + Math.floor((agoraMs - Date.UTC(2024, 9, 15)) / (28 * 86400000)) - 26
}
export function chromeDesktopDesatualizado(userAgent, agoraMs = Date.now()) {
  if (typeof userAgent !== 'string' || /Mobile|Android|iPhone|iPad|CriOS|EdgiOS/i.test(userAgent)) return false
  const m = userAgent.match(/Chrome\/(\d+)\./)
  return !!m && Number(m[1]) < minChromeAtual(agoraMs)
}

// Sinal de gente de verdade: clique em anúncio (fbclid/_fbc), link com UTM ou chegada
// vinda de outro site (Instagram, Facebook, Google...). Com qualquer um deles a visita
// nunca é barrada pelo filtro de servidor/Chrome velho.
export function veioDeAnuncio({ url, fbc, utm, ref }) {
  if (fbc) return true
  if (/[?&](fbclid|gclid|ttclid|utm_[a-z]+)=/i.test(String(url || ''))) return true
  if (utm && typeof utm === 'object' && Object.values(utm).some(v => v)) return true
  try {
    if (ref) {
      const r = new URL(String(ref)).hostname
      const h = url ? new URL(String(url)).hostname : ''
      if (r && r !== h) return true
    }
  } catch {}
  return false
}

// Robô provável: servidor ou Chrome de computador muito velho. Quem veio de clique em
// anúncio (fbclid ou _fbc) nunca entra aqui, mesmo usando VPN: assim nenhum lead de
// anúncio perde o rastreio.
export function isSuspeitoSemAnuncio({ asn, userAgent, adClick }) {
  // Com clique de anúncio só barra quando é servidor E Chrome desatualizado juntos:
  // é o revisor de anúncios da Meta (Amazon em Oregon, Chrome antigo, com fbclid).
  // Pessoa de verdade nunca navega de dentro de servidor, então lead real não cai aqui.
  if (adClick) return DATACENTER_ASNS.has(Number(asn)) && chromeDesktopDesatualizado(userAgent)
  return DATACENTER_ASNS.has(Number(asn)) || chromeDesktopDesatualizado(userAgent)
}
