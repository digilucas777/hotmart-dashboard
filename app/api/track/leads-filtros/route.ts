import { NextResponse } from 'next/server'
import { getAuthenticatedUser } from '@/app/api/meta/_utils'

// Quais filtros de status a tabela de leads mostra, e em que ordem.
const limpa = (v: unknown) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && /^[a-z]{2,20}$/.test(x)).slice(0, 40) : null)

export async function GET() {
  const { supabase, user } = await getAuthenticatedUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data } = await supabase.from('track_leads_filtros').select('ordem, ocultos').eq('user_id', user.id).maybeSingle()
  return NextResponse.json(data ?? { ordem: null, ocultos: [] }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function PUT(request: Request) {
  const { supabase, user } = await getAuthenticatedUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const b = await request.json().catch(() => null) as { ordem?: unknown; ocultos?: unknown } | null
  const ordem = limpa(b?.ordem), ocultos = limpa(b?.ocultos)
  if (!ordem || !ocultos) return NextResponse.json({ error: 'dados inválidos' }, { status: 400 })
  const { error } = await supabase.from('track_leads_filtros')
    .upsert({ user_id: user.id, ordem, ocultos, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) return NextResponse.json({ error: 'não foi possível salvar' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
