import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { getAuthenticatedUser } from '@/app/api/meta/_utils'
import { canManageTracking } from '@/app/api/track/_utils'
import { encryptSecret } from '@/lib/crypto'
import { isValidHostname } from '@/lib/security/safeFetch'
import { mapInstallationRow, type InstallationRow } from '@/lib/track/mapRow'
import type {
  TrackDomainInput,
  TrackInstallationSaveInput,
  TrackPixelInput,
  TrackTriggerInput,
} from '@/lib/track/types'

const SELECT = '*, track_pixels(*), track_domains(*), track_triggers(*)'
const VALID_DOMAIN_TIPOS = ['lp', 'checkout']
const VALID_TRIGGER_TIPOS = [
  'scroll', 'form_submit', 'click_link', 'click_element', 'url_visited', 'time_on_page', 'video_progress',
]

type SupabaseClient = Awaited<ReturnType<typeof getAuthenticatedUser>>['supabase']

export async function POST(request: Request) {
  const { supabase, user } = await getAuthenticatedUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  if (!(await canManageTracking(supabase, user.id))) {
    return NextResponse.json({ error: 'você não tem permissão de gerenciar rastreamento' }, { status: 403 })
  }

  const body = await request.json().catch(() => null) as TrackInstallationSaveInput | null
  if (!body || !body.nome?.trim()) {
    return NextResponse.json({ error: 'nome é obrigatório' }, { status: 400 })
  }
  for (const d of body.domains ?? []) {
    if (!VALID_DOMAIN_TIPOS.includes(d.tipo)) {
      return NextResponse.json({ error: `tipo de domínio inválido: ${d.tipo}` }, { status: 400 })
    }
    const cleaned = String(d.domain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!isValidHostname(cleaned)) {
      return NextResponse.json({ error: `domínio inválido: ${String(d.domain ?? '').slice(0, 80)} (use só o domínio, ex: minhaloja.com.br)` }, { status: 400 })
    }
    d.domain = cleaned
  }
  const workerSub = body.worker_subdomain?.trim().toLowerCase()
  if (workerSub && !isValidHostname(workerSub)) {
    return NextResponse.json({ error: 'subdomínio do Worker inválido (ex: track.minhaloja.com.br)' }, { status: 400 })
  }
  // Trava: o mesmo endereço de rastreador em 2 instalações faz a publicação da nova
  // "roubar" o endereço da antiga, que para de rastrear sem aviso (03/12/2026).
  // Nova instalação no mesmo domínio usa track1., track2. ...
  if (workerSub) {
    let dupQ = supabase.from('track_installations').select('id, nome').eq('worker_subdomain', workerSub)
    if (body.id) dupQ = dupQ.neq('id', body.id)
    const { data: dup } = await dupQ.limit(1)
    if (dup && dup.length) {
      const base = workerSub.replace(/^[^.]+\./, '')
      return NextResponse.json({
        error: `O endereço ${workerSub} já é usado pela instalação "${dup[0].nome}". Para outra instalação no mesmo domínio, use track1.${base} (ou track2., track3. ...).`,
      }, { status: 409 })
    }
  }
  if ((body.nome ?? '').length > 120) {
    return NextResponse.json({ error: 'nome muito longo' }, { status: 400 })
  }
  for (const t of body.triggers ?? []) {
    if (!VALID_TRIGGER_TIPOS.includes(t.tipo)) {
      return NextResponse.json({ error: `tipo de gatilho inválido: ${t.tipo}` }, { status: 400 })
    }
  }

  const installationFields: Record<string, unknown> = {
    nome: body.nome.trim(),
    worker_subdomain: workerSub || null,
    webhook_meta_event: body.webhook_meta_event?.trim() || 'Purchase',
    session_enrichment_enabled: !!body.session_enrichment_enabled,
    session_ttl_days: body.session_ttl_days ?? 7,
    diagnostico_ativo: !!body.diagnostico_ativo,
    require_tracker_src: !!body.require_tracker_src,
    meta_purchase_product_ids: (body.meta_purchase_product_ids ?? []).map(id => id.trim()).filter(Boolean),
    updated_at: new Date().toISOString(),
  }
  if (body.cloudflare_api_token) {
    const cloudflareToken = body.cloudflare_api_token.trim()
    // Token de API da Cloudflare de verdade sempre tem 40+ caracteres. Um
    // valor bem mais curto é sinal de autofill do navegador/gerenciador de
    // senhas tomando conta do campo (é type="password", pra mascarar o
    // token) — já aconteceu de verdade: uma senha salva de outro site foi
    // parar aqui sem o usuário perceber, sobrescrevendo o token real. Rejeita
    // aqui, na hora de salvar, em vez de só falhar depois no deploy.
    if (cloudflareToken.length < 40) {
      return NextResponse.json(
        { error: 'o token da Cloudflare colado não parece válido (token de API real tem 40+ caracteres) — confira com o botão de olho se não é uma senha salva pelo navegador por engano' },
        { status: 400 },
      )
    }
    installationFields.cloudflare_api_token_encrypted = encryptSecret(cloudflareToken)
  }
  if (body.hotmart_hottok && body.hotmart_hottok.trim()) {
    const hottok = body.hotmart_hottok.trim()
    const partes = hottok.split(',').map(h => h.trim()).filter(Boolean)
    if (partes.length === 0 || partes.length > 5 || partes.some(h => h.length < 10 || h.length > 200)) {
      return NextResponse.json({ error: 'o hottok da Hotmart colado não parece válido' }, { status: 400 })
    }
    installationFields.hotmart_hottok_encrypted = encryptSecret(partes.join(','))
  }

  let installationId = body.id

  if (installationId) {
    // .eq('user_id', user.id) aqui é reforço explícito, não só a RLS: mesmo
    // que outro usuário com permissão de rastreamento adivinhe/veja este ID
    // em algum lugar, essa checagem sozinha já barra edição/leitura fora do
    // que é dele — não depende só da policy do banco.
    const { data: existing } = await supabase
      .from('track_installations')
      .select('id')
      .eq('id', installationId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (!existing) return NextResponse.json({ error: 'instalação não encontrada' }, { status: 404 })

    const { error } = await supabase.from('track_installations').update(installationFields).eq('id', installationId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  } else {
    const { data: inserted, error } = await supabase
      .from('track_installations')
      .insert({
        ...installationFields,
        user_id: user.id,
        webhook_secret: crypto.randomBytes(24).toString('hex'),
        ingest_secret: crypto.randomBytes(24).toString('hex'),
      })
      .select('id')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    installationId = inserted.id as string
  }

  await syncChildren<TrackPixelInput>(supabase, 'track_pixels', installationId, body.pixels ?? [], pixel => {
    const row: Record<string, unknown> = {
      installation_id: installationId,
      pixel_id: pixel.pixel_id.trim(),
      test_event_code: pixel.test_event_code?.trim() || null,
    }
    if (pixel.capi_token) row.capi_token_encrypted = encryptSecret(pixel.capi_token.trim())
    return row
  })

  await syncChildren<TrackDomainInput>(supabase, 'track_domains', installationId, body.domains ?? [], domain => ({
    installation_id: installationId,
    domain: domain.domain.trim(),
    tipo: domain.tipo,
  }))

  await syncChildren<TrackTriggerInput>(supabase, 'track_triggers', installationId, body.triggers ?? [], trigger => ({
    installation_id: installationId,
    tipo: trigger.tipo,
    meta_event: trigger.meta_event,
    config: trigger.config ?? {},
    ativo: trigger.ativo ?? true,
  }))

  const { data: full, error: fetchError } = await supabase
    .from('track_installations')
    .select(SELECT)
    .eq('id', installationId)
    .eq('user_id', user.id)
    .single()
  if (fetchError) return NextResponse.json({ error: fetchError.message }, { status: 500 })

  return NextResponse.json({ installation: mapInstallationRow(full as unknown as InstallationRow) })
}

// Sincroniza uma lista filha (pixels/domains/triggers) com o payload recebido:
// item com id existente -> update, item sem id -> insert, id que sumiu da lista -> delete.
// Evita apagar-tudo-e-recriar pra não perder o valor criptografado dos tokens
// quando o front-end reenvia um item sem ter mudado o token dele.
async function syncChildren<T extends { id?: string }>(
  supabase: SupabaseClient,
  table: string,
  installationId: string,
  items: T[],
  buildRow: (item: T) => Record<string, unknown>,
) {
  const { data: existingRows } = await supabase.from(table).select('id').eq('installation_id', installationId)
  const existingIds = new Set(((existingRows ?? []) as { id: string }[]).map(r => r.id))
  const incomingIds = new Set(items.filter(i => i.id).map(i => i.id as string))

  const idsToDelete = [...existingIds].filter(id => !incomingIds.has(id))
  if (idsToDelete.length > 0) {
    await supabase.from(table).delete().in('id', idsToDelete)
  }

  for (const item of items) {
    const row = buildRow(item)
    if (item.id && existingIds.has(item.id)) {
      await supabase.from(table).update(row).eq('id', item.id)
    } else {
      await supabase.from(table).insert(row)
    }
  }
}
