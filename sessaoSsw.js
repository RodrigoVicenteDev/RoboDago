// sessaoSsw.js — como os robôs do rododago abrem o SSW (sem login).
//
// O SSW pôs Google reCAPTCHA no login (22/11/2026). A sessão é capturada por uma PESSOA
// pelo DAGO (Rodar robôs + extensão) e fica na API; aqui o robô só a carrega
// (ver sessaoSswApi.js). Se o SSW recusar, o robô para com "SESSÃO SSW EXPIRADA".
const { entrarComSessaoSsw, renovarSessaoSsw, SessaoSswExpirada, MENU_URL } = require("./sessaoSswApi");

function opcoesContexto() {
  return { acceptDownloads: true, viewport: { width: 1366, height: 768 } };
}

// Abre um contexto já logado (sessão compartilhada) no menu principal.
async function abrirSessaoSsw(browser) {
  const context = await browser.newContext(opcoesContexto());
  const page = await context.newPage();
  try {
    await entrarComSessaoSsw(page);
  } catch (e) {
    await context.close().catch(() => {});
    throw e;
  }
  return { context, page };
}

// Troca a Unidade do menu (campo f2). Com a sessão compartilhada, o menu fica na
// unidade em que o robô anterior deixou — quem depende dela tem que fixar a sua.
async function definirUnidadeMenu(page, sigla) {
  const seletor = 'input[name="f2"]';
  let alvo = null;
  for (let i = 0; i < 60 && !alvo; i++) {
    for (const fr of page.frames()) {
      if ((await fr.locator(seletor).count().catch(() => 0)) > 0) { alvo = fr; break; }
    }
    if (!alvo) await page.waitForTimeout(500);
  }
  if (!alvo) throw new Error("Campo Unidade (f2) do menu não encontrado.");

  const campo = alvo.locator(seletor).first();
  await campo.click({ clickCount: 3 }).catch(() => {});
  await campo.fill(sigla);
  await campo.press("Tab").catch(() => {});
  await page.waitForTimeout(1500);
  const valor = (await campo.inputValue().catch(() => "")).toUpperCase();
  if (valor !== sigla.toUpperCase()) throw new Error(`Não consegui trocar a unidade do menu para ${sigla} (ficou ${JSON.stringify(valor)}).`);
  console.log(`   Unidade do menu: ${valor}`);
}

// Devolve os cookies renovados à API ao fim de uma execução boa.
async function salvarSessaoSsw(context) {
  await renovarSessaoSsw(context);
}

module.exports = { abrirSessaoSsw, salvarSessaoSsw, definirUnidadeMenu, SessaoSswExpirada, MENU_URL, opcoesContexto };
