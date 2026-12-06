import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ligarEmailAVisita } from './recover.js'
import { sha256Hex } from './hash.js'

function kvFalso(inicial = {}) {
  const m = new Map(Object.entries(inicial))
  return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v) } }
}

test('aviso com e-mail e sck de visita existente liga o e-mail à visita', async () => {
  const kv = kvFalso({ 'sid:abc12345-sessao': '{"fbc":"fb.1.1.x"}' })
  const ok = await ligarEmailAVisita(kv, { email: ' Ana@Exemplo.com ', sck: 'abc12345-sessao', ttlSeconds: 60 })
  assert.equal(ok, true)
  assert.equal(kv.m.get(`email:${await sha256Hex('ana@exemplo.com')}`), '{"fbc":"fb.1.1.x"}')
})

test('sck sem visita, sck inválido ou e-mail inválido não grava nada', async () => {
  const kv = kvFalso({ 'sid:abc12345-sessao': '{}' })
  assert.equal(await ligarEmailAVisita(kv, { email: 'a@b.com', sck: 'naoexiste1', ttlSeconds: 60 }), false)
  assert.equal(await ligarEmailAVisita(kv, { email: 'a@b.com', sck: 'x', ttlSeconds: 60 }), false)
  assert.equal(await ligarEmailAVisita(kv, { email: 'semarroba', sck: 'abc12345-sessao', ttlSeconds: 60 }), false)
  assert.equal(kv.m.size, 1)
})
