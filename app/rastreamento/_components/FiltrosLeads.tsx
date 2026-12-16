'use client'

import { useEffect, useRef, useState, type PointerEvent as PE } from 'react'
import { createPortal } from 'react-dom'
import { EyeOff, GripVertical, Pencil, Plus, RotateCcw, X, ChevronDown } from 'lucide-react'

// Filtros de status da tabela de leads. Cada cliente escolhe quais quer ver e
// arrasta pra ordem que quiser (botão "editar"); a escolha fica salva na conta.
// Arquivo igual no TrackSpeed e no DashSpeed: muda só AVISO, URL e TEMA.
const AVISO = 'avisado pela Hotmart'
const URL_PREFS = '/api/track/leads-filtros'
const TEMA = {
  ink: '#e2e8f0', muted: '#94a3b8', faint: '#64748b', line: 'rgba(255,255,255,0.1)',
  surface: '#111120', accent: '#6366f1', accentInk: '#ffffff',
  fundo: '#0d0d1a', raiz: '',
}

export type Status =
  | 'visitou' | 'engajou' | 'busca' | 'contato' | 'lead' | 'cadastro' | 'assinou' | 'personalizado'
  | 'carrinho' | 'checkout' | 'comprou' | 'reembolsado' | 'abandonou' | 'recusado' | 'boleto' | 'pix' | 'pendente'

export type StatusInfo = { id: Status; label: string; ev: string; cor: string; fundo: string; borda: string; opcional?: boolean }

// cor vem da variável --st-<id> do painel.css (tem versão pro tema claro); hex é o reserva
const c = (id: Status, label: string, ev: string, _rgb: string, hex: string, opcional = false): StatusInfo => {
  const v = `var(--st-${id}, ${hex})`
  return { id, label, ev, cor: v, fundo: `color-mix(in srgb, ${v} 13%, transparent)`, borda: `color-mix(in srgb, ${v} 38%, transparent)`, opcional }
}

// Ordem padrão: navegação, eventos do meio do funil, compra e, no fim, recuperação.
// Os "opcionais" só aparecem quando têm lead no período (ou estão escolhidos).
export const STATUS: StatusInfo[] = [
  c('visitou', 'Só visitou', 'PageView', '148,163,184', '#94a3b8'),
  c('engajou', 'Viu a página', 'ViewContent', '59,130,246', '#60a5fa'),
  c('personalizado', 'Evento personalizado', 'rolagem, clique, vídeo...', '129,140,248', '#818cf8', true),
  c('busca', 'Fez uma busca', 'Search', '56,189,248', '#38bdf8', true),
  c('contato', 'Pediu contato', 'Contact', '163,230,53', '#a3e635', true),
  c('lead', 'Virou lead', 'Lead', '244,114,182', '#f472b6', true),
  c('cadastro', 'Cadastro completo', 'CompleteRegistration', '167,139,250', '#a78bfa', true),
  c('assinou', 'Assinou', 'Subscribe', '52,211,153', '#34d399', true),
  c('carrinho', 'Adicionou ao carrinho', 'AddToCart', '249,115,22', '#fb923c'),
  c('checkout', 'InitiateCheckout', 'abriu o checkout', '168,85,247', '#c084fc'),
  c('comprou', 'Compra aprovada', 'Purchase', '34,197,94', '#4ade80'),
  c('reembolsado', 'Reembolsado', 'reembolso ou chargeback', '168,162,158', '#a8a29e', true),
  c('abandonou', 'Abandono de carrinho', AVISO, '245,158,11', '#fbbf24'),
  c('recusado', 'Pagamento recusado', AVISO, '239,68,68', '#f87171'),
  c('boleto', 'Boleto gerado', AVISO, '34,211,238', '#22d3ee'),
  c('pix', 'Pix gerado', AVISO, '45,212,191', '#2dd4bf'),
  c('pendente', 'Pagamento pendente', AVISO, '253,224,71', '#fde047', true),
]
export const STATUS_MAP = new Map(STATUS.map(s => [s.id, s]))
const PADRAO = STATUS.map(s => s.id)

type Prefs = { ordem: Status[]; ocultos: Status[] }

// Ordem salva + status novos que ainda não estavam nela (na posição do padrão).
function normalizar(p: Partial<Prefs> | null): Prefs {
  const validos = new Set<string>(PADRAO)
  const ordem = (Array.isArray(p?.ordem) ? p!.ordem : []).filter((s, i, a) => validos.has(s) && a.indexOf(s) === i) as Status[]
  for (const id of PADRAO) {
    if (ordem.includes(id)) continue
    const antes = PADRAO.slice(0, PADRAO.indexOf(id)).reverse().find(x => ordem.includes(x))
    ordem.splice(antes ? ordem.indexOf(antes) + 1 : 0, 0, id)
  }
  const ocultos = (Array.isArray(p?.ocultos) ? p!.ocultos : []).filter(s => validos.has(s)) as Status[]
  return { ordem, ocultos }
}

export function FiltrosLeads({ contagem, status, setStatus }: {
  contagem: Partial<Record<Status, number>>
  status: Status | null
  setStatus: (fn: (prev: Status | null) => Status | null) => void
}) {
  const [prefs, setPrefs] = useState<Prefs>(() => normalizar(null))
  const [editando, setEditando] = useState<Prefs | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  // celular: só os 3 primeiros filtros (e o selecionado); o resto abre no botão "mais"
  const [abertos, setAbertos] = useState(false)
  // arraste: o item segue o ponteiro e os outros abrem espaço com animação
  const [arraste, setArraste] = useState<{ de: number; para: number; dy: number; passo: number } | null>(null)
  const linhas = useRef<(HTMLLIElement | null)[]>([])
  const medida = useRef<{ y0: number; meios: number[] } | null>(null)

  useEffect(() => {
    let vivo = true
    fetch(URL_PREFS).then(r => (r.ok ? r.json() : null)).then(j => { if (vivo && j) setPrefs(normalizar(j)) }).catch(() => {})
    return () => { vivo = false }
  }, [])

  const visiveis = prefs.ordem
    .map(id => STATUS_MAP.get(id)!)
    .filter(s => !prefs.ocultos.includes(s.id) && (!s.opcional || (contagem[s.id] ?? 0) > 0 || status === s.id))

  function alternar(id: Status) {
    setEditando(e => e && ({ ...e, ocultos: e.ocultos.includes(id) ? e.ocultos.filter(x => x !== id) : [...e.ocultos, id] }))
  }
  const mostrados = editando ? editando.ordem.filter(id => !editando.ocultos.includes(id)) : []
  const escondidos = editando ? editando.ordem.filter(id => editando.ocultos.includes(id)) : []

  function comecar(e: PE<HTMLLIElement>, i: number) {
    if (e.button !== 0) return
    // no celular só arrasta pela alça, pra lista continuar rolando com o dedo
    if (e.pointerType !== 'mouse' && !(e.target as HTMLElement).closest('[data-alca]')) return
    if ((e.target as HTMLElement).closest('button')) return
    const rects = linhas.current.slice(0, mostrados.length).map(el => el!.getBoundingClientRect())
    if (rects.length < 2) return
    medida.current = { y0: e.clientY, meios: rects.map(r => r.top + r.height / 2) }
    e.currentTarget.setPointerCapture(e.pointerId)
    e.preventDefault()
    setArraste({ de: i, para: i, dy: 0, passo: rects[1].top - rects[0].top })
  }
  function mexer(e: PE<HTMLLIElement>) {
    const m = medida.current
    if (!arraste || !m) return
    const dy = e.clientY - m.y0
    const centro = m.meios[arraste.de] + dy
    let para = 0
    m.meios.forEach((y, k) => { if (k !== arraste.de && centro > y) para++ })
    setArraste({ ...arraste, dy, para })
  }
  function soltar() {
    if (arraste && arraste.para !== arraste.de) {
      const id = mostrados[arraste.de]
      // vizinho visível onde o item vai encaixar; os escondidos ficam onde estavam
      const vizinho = mostrados[arraste.para]
      const depois = arraste.para > arraste.de
      setEditando(e => {
        if (!e) return e
        const ordem = e.ordem.filter(x => x !== id)
        const pos = ordem.indexOf(vizinho)
        ordem.splice(depois ? pos + 1 : pos, 0, id)
        return { ...e, ordem }
      })
    }
    setArraste(null); medida.current = null
  }
  function deslocamento(i: number): number {
    if (!arraste) return 0
    const { de, para, dy, passo: p } = arraste
    if (i === de) return dy
    if (de < para && i > de && i <= para) return -p
    if (para < de && i >= para && i < de) return p
    return 0
  }
  useEffect(() => {
    if (!editando) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setEditando(null) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [editando])
  async function salvar() {
    if (!editando) return
    setSalvando(true); setErro('')
    const r = await fetch(URL_PREFS, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(editando) }).catch(() => null)
    setSalvando(false)
    if (!r?.ok) { setErro('Não foi possível salvar. Tente de novo.'); return }
    setPrefs(editando)
    if (status && editando.ocultos.includes(status)) setStatus(() => null)
    setEditando(null)
  }

  const PRINCIPAIS = 3
  const extras = visiveis.length - PRINCIPAIS
  const chipInativo = { color: TEMA.muted, boxShadow: `inset 0 0 0 1px ${TEMA.line}` }
  const n = (id: Status) => (contagem[id] ?? 0).toLocaleString('pt-BR')

  return (
    <>
      {visiveis.map((s, i) => (
        <button
          key={s.id}
          onClick={() => setStatus(prev => (prev === s.id ? null : s.id))}
          title={s.ev || s.label}
          className={`${!abertos && i >= PRINCIPAIS && status !== s.id ? 'hidden sm:flex' : 'flex'} items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-colors`}
          style={status === s.id ? { background: s.fundo, color: s.cor, boxShadow: `inset 0 0 0 1px ${s.borda}` } : chipInativo}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.cor }} />
          {s.label}
          <span className="opacity-70">{n(s.id)}</span>
        </button>
      ))}
      {extras > 0 && (
        <button
          onClick={() => setAbertos(a => !a)}
          aria-expanded={abertos}
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors sm:hidden"
          style={chipInativo}
        >
          <ChevronDown size={12} style={{ transform: abertos ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
          {abertos ? 'recolher' : `mais ${extras}`}
        </button>
      )}
      <button
        onClick={() => { setErro(''); setEditando(e => (e ? null : prefs)) }}
        title="Escolher quais filtros aparecem e arrastar pra ordem que quiser"
        className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors"
        style={editando ? { background: TEMA.accent, color: TEMA.accentInk } : chipInativo}
      >
        <Pencil size={11} /> editar
      </button>

      {editando && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.55)' }} onPointerDown={e => { if (e.target === e.currentTarget) setEditando(null) }}>
          <div role="dialog" aria-label="Organizar filtros de leads" className="flex max-h-[88vh] w-full max-w-[460px] flex-col rounded-2xl shadow-2xl" style={{ background: TEMA.fundo, boxShadow: `0 0 0 1px ${TEMA.line}, 0 24px 60px rgba(0,0,0,0.5)` }}>
            <div className="flex items-start justify-between gap-3 px-5 pt-4">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold" style={{ color: TEMA.ink }}>Organizar filtros</h3>
                <p className="mt-0.5 text-[11.5px]" style={{ color: TEMA.muted }}>Segure e arraste pela alça <GripVertical size={11} className="inline" /> pra mudar a ordem.</p>
              </div>
              <button type="button" onClick={() => setEditando(null)} className="shrink-0 rounded-md p-1" style={{ color: TEMA.muted }} aria-label="fechar"><X size={16} /></button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
              <p className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: TEMA.faint }}>aparecem ({mostrados.length})</p>
              <ul className="relative grid gap-1.5" style={{ userSelect: arraste ? 'none' : undefined }}>
                {mostrados.map((id, i) => {
                  const s = STATUS_MAP.get(id)!
                  const ativo = arraste?.de === i
                  return (
                    <li
                      key={id}
                      ref={el => { linhas.current[i] = el }}
                      onPointerDown={e => comecar(e, i)}
                      onPointerMove={mexer}
                      onPointerUp={soltar}
                      onPointerCancel={soltar}
                      className="relative flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-[12px]"
                      style={{
                        background: TEMA.surface,
                        boxShadow: ativo ? `0 0 0 1px ${s.borda}, 0 10px 24px rgba(0,0,0,0.45)` : `inset 0 0 0 1px ${TEMA.line}`,
                        transform: `translateY(${deslocamento(i)}px)${ativo ? ' scale(1.02)' : ''}`,
                        transition: ativo ? 'box-shadow 120ms' : 'transform 160ms ease',
                        zIndex: ativo ? 2 : 1,
                        cursor: arraste ? 'grabbing' : 'grab',
                      }}
                    >
                      <span data-alca className="-my-2 -ml-2 flex shrink-0 items-center self-stretch px-2" style={{ color: TEMA.faint, touchAction: 'none' }}><GripVertical size={15} /></span>
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.cor }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold" style={{ color: TEMA.ink }}>{s.label}</span>
                        <span className="block truncate text-[10.5px]" style={{ color: TEMA.faint }}>{s.ev || 'evento'}{s.opcional ? ' · só quando tiver' : ''}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-[11px]" style={{ color: TEMA.muted }}>{n(id)}</span>
                      <button type="button" onClick={() => alternar(id)} className="shrink-0 rounded-md p-1" style={{ color: TEMA.muted }} title="esconder este filtro" aria-label={`esconder ${s.label}`}><EyeOff size={14} /></button>
                    </li>
                  )
                })}
              </ul>

              {escondidos.length > 0 && (
                <>
                  <p className="mb-1.5 mt-4 text-[10.5px] font-semibold uppercase tracking-wider" style={{ color: TEMA.faint }}>escondidos ({escondidos.length}) · toque pra mostrar</p>
                  <div className="flex flex-wrap gap-1.5">
                    {escondidos.map(id => {
                      const s = STATUS_MAP.get(id)!
                      return (
                        <button key={id} type="button" onClick={() => alternar(id)} className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold" style={chipInativo}>
                          <Plus size={11} /><span className="h-1.5 w-1.5 rounded-full" style={{ background: s.cor }} />{s.label}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3" style={{ borderColor: TEMA.line }}>
              <button type="button" onClick={() => setEditando({ ordem: [...PADRAO], ocultos: [] })} className="flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold" style={chipInativo}>
                <RotateCcw size={11} /> padrão
              </button>
              {erro && <span className="text-[11px] text-rose-300">{erro}</span>}
              <span className="flex-1" />
              <button type="button" onClick={() => setEditando(null)} className="rounded-full px-3 py-1.5 text-[11px] font-semibold" style={chipInativo}>cancelar</button>
              <button type="button" onClick={salvar} disabled={salvando} className="rounded-full px-4 py-1.5 text-[11px] font-semibold" style={{ background: TEMA.accent, color: TEMA.accentInk }}>
                {salvando ? 'salvando...' : 'salvar'}
              </button>
            </div>
          </div>
        </div>,
        (TEMA.raiz && document.querySelector(TEMA.raiz)) || document.body,
      )}
    </>
  )
}
