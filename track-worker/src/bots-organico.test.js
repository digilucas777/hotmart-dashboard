import { test } from "node:test"
import assert from "node:assert/strict"
import { veioDeAnuncio, isSuspeitoSemAnuncio } from "./bots.js"

const AWS = 16509
const CHROME_VELHO = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.5938.132 Safari/537.36"
const site = "https://site.com/?sck=abc"
const CHROME_NOVO = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/199.0.0.0 Safari/537.36"

test("revisor de anuncio da Meta (servidor + Chrome velho, com fbclid) e barrado", () => {
  const sinal = veioDeAnuncio({ url: "https://site.com/?fbclid=x" })
  assert.equal(isSuspeitoSemAnuncio({ asn: AWS, userAgent: CHROME_VELHO, adClick: sinal }), true)
})

test("lead do Instagram/Facebook organico (veio de outro site) nunca e barrado", () => {
  for (const ref of ["https://l.instagram.com/", "https://www.instagram.com/", "https://lm.facebook.com/", "https://www.google.com/"]) {
    const sinal = veioDeAnuncio({ url: site, ref })
    assert.equal(sinal, true, ref)
    assert.equal(isSuspeitoSemAnuncio({ asn: 7922, userAgent: CHROME_VELHO, adClick: sinal }), false, ref)
    assert.equal(isSuspeitoSemAnuncio({ asn: AWS, userAgent: CHROME_NOVO, adClick: sinal }), false, ref)
  }
})

test("link com UTM ou fbclid nunca e barrado", () => {
  assert.equal(veioDeAnuncio({ url: "https://site.com/?utm_source=bio" }), true)
  assert.equal(veioDeAnuncio({ url: site, utm: { utm_source: "ig" } }), true)
  assert.equal(veioDeAnuncio({ url: "https://site.com/?fbclid=x" }), true)
  assert.equal(veioDeAnuncio({ url: site, fbc: "fb.1.1.x" }), true)
})

test("robo de varredura: sem referencia, sem UTM, de servidor, e barrado", () => {
  const sinal = veioDeAnuncio({ url: site, ref: "", utm: {} })
  assert.equal(sinal, false)
  assert.equal(isSuspeitoSemAnuncio({ asn: AWS, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X)", adClick: sinal }), true)
  assert.equal(isSuspeitoSemAnuncio({ asn: 7922, userAgent: CHROME_VELHO, adClick: sinal }), true)
})

test("navegacao dentro do proprio site nao conta como vinda de outro site", () => {
  assert.equal(veioDeAnuncio({ url: site, ref: "https://site.com/oferta" }), false)
})
