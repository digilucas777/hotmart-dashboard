import { BOT_UA_PATTERN } from './bots.js'

function jsString(value) {
  return JSON.stringify(value ?? '')
}

// "Só no painel": o gatilho grava o evento no painel (rota /monitor, que não fala
// com a Meta) em vez de mandar pra Meta.
function buildTriggerCode(trigger) {
  const code = buildTriggerCodeBase(trigger)
  if (!trigger || !trigger.config || !trigger.config.so_painel) return code
  const ev = jsString(trigger.meta_event)
  return code.split('send(' + ev).join('sendPainel(' + ev)
}

function buildTriggerCodeBase(trigger) {
  if (!trigger.ativo) return ''
  const metaEvent = jsString(trigger.meta_event)
  const config = trigger.config || {}
  const triggerId = jsString(trigger.id)

  if (trigger.tipo === 'click_link') {
    const filtro = jsString(config.filtro || '')
    const repeticao = jsString(config.repeticao || 'once_per_page')
    return `
  (function(){
    var fired = false;
    document.addEventListener('click', function(e){
      var a = e.target.closest('a[href]');
      if (!a) return;
      if (${filtro} && a.href.indexOf(${filtro}) === -1) return;
      if (${repeticao} === 'once_per_page' && fired) return;
      if (${repeticao} === 'once_per_session' && getCookie('_ht_fired_' + ${triggerId})) return;
      fired = true;
      if (${repeticao} === 'once_per_session') document.cookie = '_ht_fired_' + ${triggerId} + '=1;path=/;max-age=86400';
      send(${metaEvent});
    }, true);
  })();`
  }

  if (trigger.tipo === 'click_element') {
    const seletor = jsString(config.filtro || '')
    return `
  (function(){
    if (!${seletor}) return;
    var fired = false;
    document.addEventListener('click', function(e){
      var el = e.target.closest(${seletor});
      if (!el || fired) return;
      fired = true;
      send(${metaEvent});
    }, true);
  })();`
  }

  if (trigger.tipo === 'scroll') {
    const pct = Number(config.porcentagem) || 50
    return `
  (function(){
    var fired = false;
    window.addEventListener('scroll', function(){
      if (fired) return;
      var scrolled = (window.scrollY + window.innerHeight) / document.body.scrollHeight * 100;
      if (scrolled >= ${pct}) { fired = true; send(${metaEvent}); }
    }, { passive: true });
  })();`
  }

  if (trigger.tipo === 'time_on_page') {
    const seconds = Number(config.segundos) || 30
    return `
  setTimeout(function(){ send(${metaEvent}); }, ${seconds * 1000});`
  }

  if (trigger.tipo === 'url_visited') {
    const contem = jsString(config.contem || '')
    return `
  (function(){
    if (${contem} && location.href.indexOf(${contem}) !== -1) send(${metaEvent});
  })();`
  }

  if (trigger.tipo === 'form_submit') {
    return `
  document.addEventListener('submit', function(e){
    var form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    var email = null, phone = null, nome = null;
    Array.prototype.forEach.call(form.elements, function(field){
      var name = (field.name || '').toLowerCase().replace(/[-_]/g, '');
      if (!name) return;
      if (name === 'email') email = field.value;
      else if (['tel', 'telefone', 'phone', 'celular', 'whatsapp'].indexOf(name) !== -1) phone = field.value;
      else if (name === 'name' || name === 'nome') nome = field.value;
    });
    send(${metaEvent}, { email: email, phone: phone, nome: nome });
  }, true);`
  }

  if (trigger.tipo === 'video_progress') {
    // Funciona com tags <video> nativas (HTML5/auto). Players customizados (ex:
    // VTURB) que não usam <video> não são suportados nesta versão.
    const thresholds = String(config.percentuais || '25,50,75,100')
      .split(',').map(s => Number(s.trim())).filter(n => n > 0 && n <= 100)
    return `
  (function(){
    var fired = {};
    var thresholds = ${JSON.stringify(thresholds)};
    document.querySelectorAll('video').forEach(function(video){
      video.addEventListener('timeupdate', function(){
        if (!video.duration) return;
        var pct = (video.currentTime / video.duration) * 100;
        thresholds.forEach(function(t){
          if (pct >= t && !fired[t]) { fired[t] = true; send(${metaEvent}, { percentual: t }); }
        });
      });
    });
  })();`
  }

  return ''
}

// Carrega o pixel nativo da Meta automaticamente — não precisa colar nada na
// página na mão. É o mesmo código que a própria Meta fornece (só gerado por
// nós). Serve pra: (1) ferramentas como o Meta Pixel Helper conseguirem
// detectar o pixel rodando; (2) o PageView do navegador ser cruzado com o
// nosso PageView via CAPI usando o mesmo event_id, sem contar em dobro —
// é a arquitetura "Pixel + Conversions API" que a própria Meta recomenda.
function buildPixelLoaderCode(pixelIds) {
  if (!pixelIds || pixelIds.length === 0) return ''
  // autoConfig desligado ANTES do init: por padrão o pixel da Meta tenta detectar
  // "Purchase" (e outros eventos padrão) sozinho, só olhando o conteúdo da página
  // (preço, texto de confirmação/agradecimento) — sem nenhum fbq('track', ...)
  // nosso. Isso soma em cima do Purchase que a gente já manda certo pelo servidor
  // (webhook + CAPI, com dedup por transação), duplicando a compra no Gerenciador
  // de Eventos sem aparecer em nenhum log nosso (o navegador manda direto pra
  // Meta, nunca passa pelo nosso Worker). Confirmado num caso real: Gerenciador
  // de Eventos recebeu 14 "Compra" no dia, nosso sistema mandou só 5.
  const initCalls = pixelIds.map(id => `fbq('set', 'autoConfig', false, ${jsString(String(id))});\n  fbq('init', ${jsString(String(id))});`).join('\n  ')
  return `
  !function(f,b,e,v,n,t,s)
  {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};
  if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
  n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];
  s.parentNode.insertBefore(t,s)}(window, document,'script',
  'https://connect.facebook.net/en_US/fbevents.js');
  ${initCalls}`
}

// Cola o session_id (sid) como ?sck=... nos links que apontam pro checkout —
// é assim que o webhook depois consegue cruzar a compra (que chega sem saber
// nada da navegação) com a sessão (fbp/fbc/geo/ip) salva no PageView. Roda no
// carregamento da página e observa mudanças no DOM (menus/CTAs que só
// aparecem depois, ex: carregados via JS). Não decora se já tiver um "sck" na
// URL (não sobrescreve um valor que já esteja lá por outro motivo).
function buildCheckoutDecoratorCode(checkoutDomains) {
  if (!checkoutDomains || checkoutDomains.length === 0) return ''
  return `
  (function(){
    var checkoutHosts = ${JSON.stringify(checkoutDomains)};
    function isCheckoutLink(href){
      try {
        var u = new URL(href, location.href);
        return checkoutHosts.some(function(host){ return u.hostname === host || u.hostname.slice(-host.length - 1) === '.' + host; });
      } catch (e) { return false; }
    }
    function decorate(link){
      if (link.getAttribute('data-ht-decorated') || !link.href || !isCheckoutLink(link.href)) return;
      try {
        var u = new URL(link.href);
        if (!u.searchParams.has('sck')) u.searchParams.set('sck', sid);
        // fbp/fbc também direto no link, não só o "sck" (que é só um ponteiro
        // pra sessão salva no KV via /collect). Bloqueador de anúncio/
        // privacidade (comum sobretudo no público francês) deixa esse script
        // decorar o link normalmente (é só DOM, sem rede) mas pode bloquear
        // especificamente a chamada de rede que salva a sessão — nesse caso o
        // sck vira um ponteiro pra nada. Levando fbp/fbc no próprio link, o
        // dado mais importante pra correspondência chega de qualquer jeito,
        // sem depender desse cruzamento ter funcionado.
        if (fbp && !u.searchParams.has('fbp')) u.searchParams.set('fbp', fbp);
        if (fbc && !u.searchParams.has('fbc')) u.searchParams.set('fbc', fbc);
        // O "src" já é usado manualmente (pra identificar a página/variante
        // de origem) — a gente só ACRESCENTA "-tracker" no valor que já tá
        // lá, nunca inventa um valor novo nem sobrescreve o que já existe.
        // É esse sufixo que diferencia, do lado do webhook, uma venda desse
        // funil rastreado de uma venda de outro pixel/campanha que usa o
        // mesmo produto da Hotmart sem passar por uma página com o script.
        var existingSrc = u.searchParams.get('src');
        if (existingSrc && existingSrc.toLowerCase().indexOf('tracker') === -1) {
          u.searchParams.set('src', existingSrc + '-tracker');
        }
        link.href = u.toString();
        link.setAttribute('data-ht-decorated', '1');
      } catch (e) {}
    }
    function decorateAll(){
      document.querySelectorAll('a[href]').forEach(decorate);
    }
    decorateAll();
    new MutationObserver(decorateAll).observe(document.documentElement, { childList: true, subtree: true });
    // Players com Shadow DOM (ex: VTURB) escondem o <a> de comprar de dentro
    // de um componente próprio — nem o querySelectorAll nem o MutationObserver
    // acima enxergam esse link (Shadow DOM não aparece em buscas do document
    // "de fora"), então o sck/-tracker nunca era colado nele e a compra sempre
    // chegava sem sessão cruzada (sem fbp/fbc). e.composedPath() atravessa
    // Shadow DOM (mesmo "closed") e devolve o caminho real do clique — por
    // isso decoramos de novo aqui, em cima da hora, como rede de segurança
    // (decorate() já ignora quem já foi decorado, então repetir é barato).
    function findLinkInPath(e){
      var path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      for (var i = 0; i < path.length; i++) {
        var node = path[i];
        if (node && node.tagName === 'A' && node.href) return node;
      }
      return null;
    }
    // Clique num link de checkout é a melhor aproximação que temos de
    // "iniciou o checkout" nesta página (a Hotmart processa o InitiateCheckout
    // de verdade do lado dela, fora do nosso alcance) — manda só pro NOSSO
    // painel (MONITOR_URL, nunca pra Meta) pra dar uma métrica comparável.
    var icSent = false;
    document.addEventListener('click', function(e){
      var a = findLinkInPath(e);
      if (!a || !isCheckoutLink(a.href)) return;
      decorate(a);
      if (icSent) return;
      icSent = true;
      fetch(MONITOR_URL, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_name: 'InitiateCheckout', session_id: sid, url: location.href }),
      }).catch(function(){});
    }, true);
  })();`
}

export function buildSnippet({ sessionTtlDays, triggers, checkoutDomains, workerOrigin, pixelIds, defaultContentId, datacenter = false, minChrome = 0 }) {
  const sessionTtlSeconds = Math.max(1, Number(sessionTtlDays) || 7) * 86400
  const triggerCode = (triggers || []).map(buildTriggerCode).join('\n')
  const checkoutDecoratorCode = buildCheckoutDecoratorCode(checkoutDomains)
  const pixelLoaderCode = buildPixelLoaderCode(pixelIds)
  // Sem content_ids, a Meta não consegue casar ViewContent/AddToCart com o
  // catálogo (avisa "pixel não recebe content_id") — isso trava anúncio
  // dinâmico/retargeting. Site de produto único: um content_id fixo (o
  // mesmo produto configurado no filtro de Purchase) resolve pra todo
  // evento do navegador de uma vez, sem precisar marcar produto por produto.
  const defaultContentIdCode = defaultContentId
    ? `{ content_ids: [${jsString(String(defaultContentId))}], content_type: 'product' }`
    : 'null'

  return `(function(){
  // Robô (verificador de anúncios da Meta, Google, navegador automático...):
  // sai antes de carregar o pixel, então nada dele chega no Facebook.
  try {
    if (navigator.webdriver || new RegExp(${jsString(BOT_UA_PATTERN)}, 'i').test(navigator.userAgent || '')) return;
  } catch (e) {}
  // Visita de servidor (nuvem) ou Chrome de computador muito velho, sem nenhum sinal
  // de gente de verdade: robô de varredura. Quem veio de anúncio (fbclid/_fbc), de link
  // com UTM ou de outro site (Instagram, Facebook, Google...) nunca sai aqui.
  try {
    var refTs = '';
    try { refTs = document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) {}
    var adClick = /[?&](fbclid|gclid|ttclid|utm_[a-z]+)=/i.test(location.search) || /(?:^|; )(_fbc|_ht_utm)=/.test(document.cookie) || !!localStorage.getItem('_fbc') || (!!refTs && refTs !== location.hostname);
    if (!adClick) {
      if (${datacenter ? 'true' : 'false'}) return;
      var uaTs = navigator.userAgent || '', chromeTs = uaTs.match(/Chrome\\/(\\d+)\\./);
      if (chromeTs && !/Mobile|Android|iPhone|iPad|CriOS|EdgiOS/i.test(uaTs) && Number(chromeTs[1]) < ${Number(minChrome) || 0}) return;
    }
  } catch (e) {}
  // Precisa ser uma URL absoluta pro domínio do Worker: esse script roda no
  // contexto da PÁGINA que o carregou (ex: lecoursdejoy.store), não no
  // domínio de onde ele foi baixado — uma URL relativa tipo '/collect'
  // mandaria a chamada pro próprio site do cliente, que não tem essa rota.
  var COLLECT_URL = ${jsString(workerOrigin || '')} + '/collect';
  var MONITOR_URL = ${jsString(workerOrigin || '')} + '/monitor';
  function sendPainel(eventName){
    try {
      fetch(MONITOR_URL, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_name: eventName, session_id: sid, url: location.href }) }).catch(function(){});
    } catch (e) {}
  }
  var SESSION_TTL_SECONDS = ${sessionTtlSeconds};
${pixelLoaderCode}
  // Guarda cada dado da visita em 3 lugares (cookie, sessionStorage e
  // localStorage). Achado real (22/11/2026): no navegador interno do
  // Facebook/Instagram no iPhone, ao trocar de página por botão via JS
  // (pressel com link em base64), os cookies chegavam apagados mas a memória
  // da aba não. Lendo dos 3, a visita, as UTMs e o fbc sobrevivem.
  function readCookie(name){
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function readStore(store, name){
    try {
      var raw = store.getItem(name);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || (o.e && o.e < Date.now())) { store.removeItem(name); return null; }
      return o.v == null ? null : String(o.v);
    } catch (e) { return null; }
  }
  function setVal(name, value, maxAge){
    document.cookie = name + '=' + encodeURIComponent(value) + ';path=/;max-age=' + maxAge + ';SameSite=Lax';
    var item = JSON.stringify({ v: value, e: Date.now() + maxAge * 1000 });
    try { sessionStorage.setItem(name, item); } catch (e) {}
    try { localStorage.setItem(name, item); } catch (e) {}
  }
  function getCookie(name){
    var v = readCookie(name);
    if (v) {
      // espelha na memória da aba e do aparelho, pra sobreviver se o cookie sumir na próxima página
      try { if (!sessionStorage.getItem(name)) { var it = JSON.stringify({ v: v, e: Date.now() + SESSION_TTL_SECONDS * 1000 }); sessionStorage.setItem(name, it); localStorage.setItem(name, it); } } catch (e) {}
      return v;
    }
    var s = null;
    try { s = readStore(sessionStorage, name); } catch (e) {}
    if (!s) { try { s = readStore(localStorage, name); } catch (e) {} }
    return s;
  }
  function getOrCreateSid(){
    var existing = getCookie('_ht_sid');
    if (existing) {
      // veio da memória (cookie apagado): recria o cookie
      if (!readCookie('_ht_sid')) { try { setVal('_ht_sid', existing, SESSION_TTL_SECONDS); } catch (e) {} }
      return existing;
    }
    var id = (crypto.randomUUID ? crypto.randomUUID() : (String(Date.now()) + Math.random().toString(16).slice(2)));
    setVal('_ht_sid', id, SESSION_TTL_SECONDS);
    return id;
  }
  // A ideia é usar SÓ esse script (sem o pixel nativo da Meta na página), então
  // ninguém mais cria os cookies _fbp/_fbc — por isso geramos nós mesmos, no
  // mesmo formato oficial da Meta. Se algum dia a Meta carregar o pixel dela
  // também, ela reaproveita esses cookies em vez de criar outros (evita
  // identidades divergentes pro mesmo visitante).
  function getOrCreateFbp(){
    var existing = getCookie('_fbp');
    if (existing) return existing;
    var id = 'fb.1.' + Date.now() + '.' + Math.floor(Math.random() * 2147483647);
    setVal('_fbp', id, 7776000);
    return id;
  }
  function getOrCreateFbc(){
    var existing = getCookie('_fbc');
    if (existing) return existing;
    var params = new URLSearchParams(location.search);
    var fbclid = params.get('fbclid');
    if (!fbclid) return null;
    var id = 'fb.1.' + Date.now() + '.' + fbclid;
    setVal('_fbc', id, 7776000);
    return id;
  }
  // UTM só vem na URL da página de entrada (o clique no anúncio) — páginas
  // seguintes na mesma sessão não têm mais o parâmetro. Por isso guarda num
  // cookie na primeira vez que aparece e reaproveita depois, igual ao fbc.
  function getOrCreateUtm(){
    var keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
    var params = new URLSearchParams(location.search);
    var current = {};
    var hasAny = false;
    keys.forEach(function(k){
      var v = params.get(k);
      if (v) { current[k] = v; hasAny = true; }
    });
    if (hasAny) {
      setVal('_ht_utm', JSON.stringify(current), SESSION_TTL_SECONDS);
      return current;
    }
    var stored = getCookie('_ht_utm');
    if (stored) {
      try { return JSON.parse(stored); } catch (e) { return {}; }
    }
    return {};
  }
  // "src" é o parâmetro que a Hotmart já usa pra origem de tráfego (fora do
  // nosso rastreamento) — só exibimos ele no painel de diagnóstico quando
  // aparece na URL, não usamos pra cruzar sessão (isso continua sendo só o
  // "sck"). Mesma lógica de "só na 1ª página, guarda e reaproveita" do UTM.
  function getOrCreateSrc(){
    var current = new URLSearchParams(location.search).get('src');
    if (current) {
      setVal('_ht_src', current, SESSION_TTL_SECONDS);
      return current;
    }
    return getCookie('_ht_src');
  }
  // A sessão (fbp/fbc/geo/ip) só precisa ser gravada uma vez no KV — gravar de
  // novo a cada evento estourava rápido a cota gratuita (1000 gravações/dia).
  // sessionStorage sobrevive entre páginas na mesma aba, então isso marca só a
  // 1ª chamada da sessão inteira, não a 1ª de cada página.
  function isNewSession(){
    try {
      // Marca QUAL visita já foi registrada, não só "já registrou": se o
      // código da visita mudar (cookie apagado), a nova precisa ser gravada,
      // senão a venda chega com um sck que o robô não conhece.
      if (sessionStorage.getItem('_ht_registered') === sid) return false;
      sessionStorage.setItem('_ht_registered', sid);
      return true;
    } catch (e) {
      return true;
    }
  }
  var sid = getOrCreateSid();
  var fbp = getOrCreateFbp();
  var fbc = getOrCreateFbc();
  var utm = getOrCreateUtm();
  var src = getOrCreateSrc();
  var DEFAULT_CONTENT_PARAMS = ${defaultContentIdCode};
  function send(eventName, extra){
    // Só gera event_id pro PageView, que é o único evento que também pode
    // vir do pixel nativo do navegador — é esse ID compartilhado que deixa a
    // Meta fundir os dois em 1 só, em vez de contar em dobro.
    var eventId = (eventName === 'PageView' && crypto.randomUUID) ? crypto.randomUUID() : null;
    // DEFAULT_CONTENT_PARAMS entra primeiro (content_ids/content_type do
    // produto único do site) e "extra" por cima — assim um gatilho que um
    // dia precise mandar o próprio content_id sempre pode sobrescrever.
    var mergedParams = {};
    if (DEFAULT_CONTENT_PARAMS) { for (var k1 in DEFAULT_CONTENT_PARAMS) mergedParams[k1] = DEFAULT_CONTENT_PARAMS[k1]; }
    if (extra) { for (var k2 in extra) mergedParams[k2] = extra[k2]; }
    var payload = {
      event_name: eventName,
      session_id: sid,
      fbp: fbp,
      fbc: fbc,
      url: location.href,
      ref: document.referrer || '',
      utm: utm,
      src: src,
      new_session: isNewSession(),
      params: mergedParams,
      event_id: eventId
    };
    var body = JSON.stringify(payload);
    // sendBeacon parecia a escolha óbvia (sobrevive ao descarregamento da
    // página), mas em teste real ele volta "true" (fila aceita) e o pedido
    // nunca chega no servidor — sem erro nenhum visível. fetch com
    // keepalive:true cobre o mesmo caso de uso (continua mesmo depois da
    // página fechar) e se mostrou 100% confiável nos testes.
    fetch(COLLECT_URL, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(function(){});
    if (eventName === 'PageView' && window.fbq) {
      window.fbq('track', 'PageView', {}, eventId ? { eventID: eventId } : undefined);
    }
  }
  // Deixa o sck já disponível na própria URL da página (sem recarregar) —
  // players de vídeo embutido (ex: VTURB) costumam ter uma opção de "repassar
  // parâmetros da URL atual" pro link do botão de comprar. Ligando essa opção
  // no player, o sck é herdado de graça, sem precisar decorar o link (que a
  // gente não alcança quando o botão vive dentro de um player de outra
  // origem/iframe). checkoutUrl() é a via manual, pra quem consegue configurar
  // uma URL de destino dinâmica/JS no player em vez de um link fixo.
  try {
    var pageUrl = new URL(location.href);
    if (!pageUrl.searchParams.has('sck')) {
      pageUrl.searchParams.set('sck', sid);
      history.replaceState(null, '', pageUrl.toString());
    }
  } catch (e) {}
  function decorateCheckoutUrl(rawUrl){
    try {
      var u = new URL(rawUrl, location.href);
      if (!u.searchParams.has('sck')) u.searchParams.set('sck', sid);
      if (fbp && !u.searchParams.has('fbp')) u.searchParams.set('fbp', fbp);
      if (fbc && !u.searchParams.has('fbc')) u.searchParams.set('fbc', fbc);
      var existingSrc = u.searchParams.get('src');
      if (existingSrc && existingSrc.toLowerCase().indexOf('tracker') === -1) {
        u.searchParams.set('src', existingSrc + '-tracker');
      }
      return u.toString();
    } catch (e) { return rawUrl; }
  }
  window.HotTrack = { track: send, checkoutUrl: decorateCheckoutUrl };
  send('PageView');
${checkoutDecoratorCode}
${triggerCode}
})();`
}
