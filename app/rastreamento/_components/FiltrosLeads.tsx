'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Pencil, RotateCcw } from 'lucide-react'

// Filtros de status da tabela de leads. Cada cliente escolhe quais quer ver e
// arrasta pra ordem que quiser (botão "editar"); a escolha fica salva na conta.
// Arquivo igual no TrackSpeed e no DashSpeed: muda só AVISO, URL e TEMA.
const AVISO = 'avisado pela Hotmart'
const URL_PREFS = '/api/track/leads-filtros'
const TEMA = {
  ink: '#e2e8f0', muted: '#94a3b8', faint: '#64748b', line: 'rgba(255,255,255,0.1)',
  surface: '#111120', accent: '#6366f1', accentInk: '#ffffff',
}

export type Status =
  | 'visitou' | 'engajou' | 'busca' | 'contato' | 'lead' | 'cadastro' | 'assinou' | 'personalizado'
  | 'carrinho' | 'checkout' | 'comprou' | 'reembolsado' | 'abandonou' | 'recusado' | 'boleto'

export type StatusInfo = { id: Status; label: string; ev: string; cor: string; fundo: string; borda: string; opcional?: boolean }

const c = (id: Status, label: string, ev: string, rgb: string, hex: string, opcional = false): StatusInfo =>
  ({ id, label, ev, cor: hex, fundo: `rgba(${rgb},0.12)`, borda: `rgba(${rgb},0.35)`, opcional })

// Ordem padrão: navegação, eventos do meio do funil, compra e, no fim, recuperação.
// Os "opcionais" só aparecem quando têm lead no período (ou estão escolhidos).
export const STATUS: StatusInfo[] = [
  c('visitou', 'Só visitou', 'PageView', '148,163,184', '#94a3b8'),
  c('engajou', 'Viu a página', 'ViewContent', '59,130,246', '#60a5fa'),
  c('personalizado', 'Evento personalizado', 'rolagem, clique, vídeo...', '129,140,248', '#818cf8', true),
  c('busca', 'Fez uma busca', 'Search', '45,212,191', '#2dd4bf', true),
  c('contato', 'Pediu contato', 'Contact', '163,230,53', '#a3e635', true),
  c('lead', 'Virou lead', 'Lead', '244,114,182', '#f472b6', true),
  c('cadastro', 'Cadastro completo', 'CompleteRegistration', '167,139,250', '#a78bfa', true),
  c('assinou', 'Assinou', 'Subscribe', '52,211,153', '#34d399', true),
  c('carrinho', 'Adicionou ao carrinho', 'AddToCart', '249,115,22', '#fb923c'),
  c('checkout', 'InitiateCheckout', '', '168,85,247', '#c084fc'),
  c('comprou', 'Compra aprovada', 'Purchase', '34,197,94', '#4ade80'),
  c('reembolsado', 'Reembolsado', 'reembolso ou chargeback', '168,162,158', '#a8a29e', true),
  c('abandonou', 'Abandono de carrinho', AVISO, '245,158,11', '#fbbf24'),
  c('recusado', 'Pagamento recusado', AVISO, '239,68,68', '#f87171'),
  c('boleto', 'Boleto/Pix gerado', AVISO, '34,211,238', '#22d3ee'),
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
  const arrastando = useRef<Status | null>(null)

  useEffect(() => {
    let vivo = true
    fetch(URL_PREFS).then(r => (r.ok ? r.json() : null)).then(j => { if (vivo && j) setPrefs(normalizar(j)) }).catch(() => {})
    return () => { vivo = false }
  }, [])

  const visiveis = prefs.ordem
    .map(id => STATUS_MAP.get(id)!)
    .filter(s => !prefs.ocultos.includes(s.id) && (!s.opcional || (contagem[s.id] ?? 0) > 0 || status === s.id))

  function mover(id: Status, para: number) {
    setEditando(e => {
      if (!e) return e
      const ordem = e.ordem.filter(x => x !== id)
      ordem.splice(Math.max(0, Math.min(para, ordem.length)), 0, id)
      return { ...e, ordem }
    })
  }
  function alternar(id: Status) {
    setEditando(e => e && ({ ...e, ocultos: e.ocultos.includes(id) ? e.ocultos.filter(x => x !== id) : [...e.ocultos, id] }))
  }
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

  const chipInativo = { color: TEMA.muted, boxShadow: `inset 0 0 0 1px ${TEMA.line}` }
  const n = (id: Status) => (contagem[id] ?? 0).toLocaleString('pt-BR')

  return (
    <>
      {visiveis.map(s => (
        <button
          key={s.id}
          onClick={() => setStatus(prev => (prev === s.id ? null : s.id))}
          title={s.ev || s.label}
          className="flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold transition-colors"
          style={status === s.id ? { background: s.fundo, color: s.cor, boxShadow: `inset 0 0 0 1px ${s.borda}` } : chipInativo}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.cor }} />
          {s.label}
          <span className="opacity-70">{n(s.id)}</span>
        </button>
      ))}
      <button
        onClick={() => { setErro(''); setEditando(e => (e ? null : prefs)) }}
        title="Escolher quais filtros aparecem e arrastar pra ordem que quiser"
        className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors"
        style={editando ? { background: TEMA.accent, color: TEMA.accentInk } : chipInativo}
      >
        <Pencil size={11} /> editar
      </button>

      {editando && (
        <div className="mt-2 w-full rounded-xl p-3" style={{ background: TEMA.surface, boxShadow: `inset 0 0 0 1px ${TEMA.line}` }}>
          <p className="mb-2 text-[11px]" style={{ color: TEMA.muted }}>
            Arraste pra mudar a ordem (ou use as setas) e desmarque o que não quer ver. Eventos que só aparecem quando acontecem estão marcados com &quot;quando tiver&quot;.
          </p>
          <ul className="grid gap-1">
            {editando.ordem.map((id, i) => {
              const s = STATUS_MAP.get(id)!
              const mostra = !editando.ocultos.includes(id)
              return (
                <li
                  key={id}
                  draggable
                  onDragStart={e => { arrastando.current = id; e.dataTransfer.effectAllowed = 'move' }}
                  onDragOver={e => { e.preventDefault(); const de = arrastando.current; if (de && de !== id) mover(de, i) }}
                  onDragEnd={() => { arrastando.current = null }}
                  className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px]"
                  style={{ boxShadow: `inset 0 0 0 1px ${TEMA.line}`, opacity: mostra ? 1 : 0.5, cursor: 'grab' }}
                >
                  <GripVertical size={13} style={{ color: TEMA.faint }} className="shrink-0" />
                  <input type="checkbox" checked={mostra} onChange={() => alternar(id)} className="shrink-0" style={{ accentColor: s.cor }} aria-label={`mostrar ${s.label}`} />
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: s.cor }} />
                  <span className="truncate font-semibold" style={{ color: TEMA.ink }}>{s.label}</span>
                  <span className="hidden truncate sm:inline" style={{ color: TEMA.faint }}>{s.ev}{s.opcional ? ' · quando tiver' : ''}</span>
                  <span className="ml-auto shrink-0 tabular-nums" style={{ color: TEMA.muted }}>{n(id)}</span>
                  <button type="button" onClick={() => mover(id, i - 1)} disabled={i === 0} className="shrink-0 rounded p-0.5 disabled:opacity-30" style={{ color: TEMA.muted }} aria-label="subir"><ArrowUp size={12} /></button>
                  <button type="button" onClick={() => mover(id, i + 1)} disabled={i === editando.ordem.length - 1} className="shrink-0 rounded p-0.5 disabled:opacity-30" style={{ color: TEMA.muted }} aria-label="descer"><ArrowDown size={12} /></button>
                </li>
              )
            })}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={salvar} disabled={salvando} className="rounded-full px-3 py-1 text-[11px] font-semibold" style={{ background: TEMA.accent, color: TEMA.accentInk }}>
              {salvando ? 'salvando...' : 'salvar'}
            </button>
            <button type="button" onClick={() => setEditando({ ordem: [...PADRAO], ocultos: [] })} className="flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold" style={chipInativo}>
              <RotateCcw size={11} /> voltar ao padrão
            </button>
            <button type="button" onClick={() => setEditando(null)} className="rounded-full px-3 py-1 text-[11px] font-semibold" style={chipInativo}>cancelar</button>
            {erro && <span className="text-[11px] text-rose-300">{erro}</span>}
          </div>
        </div>
      )}
    </>
  )
}
