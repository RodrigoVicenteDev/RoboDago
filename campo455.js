// Preenche os filtros da opção 455 do SSW em velocidade humana.
// Digitar rápido demais atropela o SSW: o 38/39 ("Dados complementares 2 e 3") começam travados
// e só destravam um instante depois que o 37 muda (10/12/2026, o "A" foi parar na data).
// Por isso: clica em cada campo, digita tecla a tecla e dá um respiro antes do próximo.
// 37, 38 e 39 vão por último, cada um com o seu clique.

const ATRASO_TECLA_MS = 120;
const RESPIRO_MS = 800;

async function digitar(page, id, valor) {
  const campo = page.locator(`input[id="${id}"]`).first();
  await campo.waitFor({ state: "visible", timeout: 30000 });
  await campo.click({ clickCount: 3 });
  await page.keyboard.press("Delete");
  if (String(valor)) await page.keyboard.type(String(valor), { delay: ATRASO_TECLA_MS });
  await page.waitForTimeout(RESPIRO_MS);
}

async function preencher455(page, campos, complementares) {
  for (const [id, valor] of campos) await digitar(page, id, valor);

  const [c37, c38, c39] = complementares;
  await digitar(page, 37, c37);
  await digitar(page, 38, c38);
  await digitar(page, 39, c39);

  // Confere antes de gerar: se algo saiu do lugar, para aqui (não gera relatório errado)
  const esperado = [...campos, [37, c37], [38, c38], [39, c39]];
  for (const [id, valor] of esperado) {
    const atual = await page.locator(`input[id="${id}"]`).first().inputValue();
    if (atual !== String(valor)) throw new Error(`455: campo ${id} ficou "${atual}" (esperado "${valor}").`);
  }
}

module.exports = { preencher455 };
