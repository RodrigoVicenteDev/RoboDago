// sessaoSswApi.js — sessão SSW compartilhada pelos robôs (mesmo arquivo em todos os repos).
//
// O SSW pôs Google reCAPTCHA no login (22/11/2026) e o navegador do robô não passa nele.
// Uma PESSOA loga no Chrome dela pelo DAGO (extensão "DAGO - Sessão SSW", usuário dora)
// e a sessão fica guardada na API. Os robôs NÃO fazem login: carregam essa sessão.
// Se o SSW não aceitar, o robô avisa a API e para com "SESSÃO SSW EXPIRADA" — o DAGO
// então pede a autenticação de novo para quem disparar o próximo robô.
//
// .env: DAGO_API_BASE e ROBO_TOKEN (o mesmo do back). Opcional: SSW_SESSAO_CACHE.
// 02/12/2026: SSW_LOGIN_DIRETO=1 = login com usuário/senha (SITE_*), sem a sessão compartilhada.
const fs = require("fs");
const path = require("path");

const MENU_URL = "https://tms.ssw.inf.br/bin/menu01";
const API = () => (process.env.DAGO_API_BASE ?? "https://api.paineldg.com.br").replace(/\/+$/, "");
const CACHE = () => process.env.SSW_SESSAO_CACHE || path.join(__dirname, ".sessao-ssw-cache.json");

let capturaAtual = null;

class SessaoSswExpirada extends Error {
  constructor(msg) {
    super(msg || "SESSÃO SSW EXPIRADA — alguém precisa autenticar pelo DAGO (Rodar robôs).");
    this.name = "SessaoSswExpirada";
    this.sessaoExpirada = true;
  }
}

function headersRobo() {
  const token = process.env.ROBO_TOKEN ?? "";
  if (!token) throw new Error("ROBO_TOKEN ausente no .env do robô (o mesmo valor do back).");
  return { "X-Robo-Token": token, "Content-Type": "application/json" };
}

async function chamar(metodo, rota, corpo) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    return await fetch(`${API()}/api/robos-ssw/${rota}`, {
      method: metodo,
      headers: headersRobo(),
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(t);
  }
}

function gravarCache(dados) {
  try {
    fs.writeFileSync(CACHE(), JSON.stringify(dados), { mode: 0o600 });
    fs.chmodSync(CACHE(), 0o600);
  } catch {}
}

// Busca a sessão na API; se a API estiver fora do ar, usa a última cópia local.
async function obterSessaoSsw() {
  let res;
  try {
    res = await chamar("GET", "robo/sessao");
  } catch (e) {
    res = null;
    console.warn("⚠️ API do DAGO inacessível ao buscar a sessão SSW:", e?.message || e);
  }

  if (res && res.status === 404) throw new SessaoSswExpirada();
  if (res && res.ok) {
    const dados = await res.json();
    gravarCache(dados);
    return dados;
  }
  if (res) console.warn(`⚠️ API respondeu ${res.status} ao buscar a sessão SSW; tentando a cópia local.`);

  if (fs.existsSync(CACHE())) {
    console.log("↩️ Usando a última sessão SSW salva localmente.");
    return JSON.parse(fs.readFileSync(CACHE(), "utf8"));
  }
  throw new Error("Sem acesso à API do DAGO e sem cópia local da sessão SSW.");
}

async function avisarExpirada(motivo) {
  try {
    await chamar("POST", "robo/sessao/expirada", { capturaId: capturaAtual, motivo });
  } catch {}
  try { fs.rmSync(CACHE(), { force: true }); } catch {}
}

async function acharFrameComOpcao(page) {
  for (const fr of page.frames()) {
    if ((await fr.locator('input[name="f3"]').count().catch(() => 0)) > 0) return fr;
  }
  return null;
}

// ---------------- login direto (02/12/2026) ----------------
// O SSW trocou o reCAPTCHA por SMS que LIBERA O IP. Com o IP do servidor liberado, o robô volta a
// logar sozinho com usuário/senha, como antes de 22/11. Liga com SSW_LOGIN_DIRETO=1 no .env do robô
// (precisa de SITE_DOMINIO, SITE_CPF, SITE_USER, SITE_PASS). Sem a env = sessão compartilhada.
// O SSW recusa navegador headless (403): o robô tem que rodar com tela (xvfb-run no servidor).
const LOGIN_URL = "https://tms.ssw.inf.br/bin/ssw0422";
const loginDiretoLigado = () => String(process.env.SSW_LOGIN_DIRETO ?? "0").trim() === "1";

async function salvarFalhaLogin(page) {
  try {
    fs.mkdirSync("debug", { recursive: true });
    await page.screenshot({ path: path.join("debug", "falha_login_ssw.png"), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join("debug", "falha_login_ssw.html"), await page.content().catch(() => ""), "utf8");
    console.error("   Print e HTML da tela: debug/falha_login_ssw.png / .html");
  } catch {}
}

// Preenche f1..f4 e confere. No load a página do SSW foca o campo Usuário (50 ms depois):
// digitando nessa hora, o Domínio ficava vazio ("Informe o domínio.", 03/12/2026).
async function preencherLogin(page, valores) {
  const nomes = ["Domínio", "CPF", "Usuário", "Senha"];
  const campo = (i) => page.locator(`input[id="${i + 1}"]`);
  let errados = [];

  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    for (let i = 0; i < valores.length; i++) await campo(i).fill(valores[i], { timeout: 15000 });
    await page.waitForTimeout(300);

    errados = [];
    for (let i = 0; i < valores.length; i++) {
      const { valor, max } = await campo(i).evaluate((el) => ({ valor: el.value, max: el.maxLength }));
      // o campo pode cortar no maxlength
      const aceitos = [valores[i], max > 0 ? valores[i].slice(0, max) : valores[i]];
      if (!aceitos.some((v) => v.toUpperCase() === valor.toUpperCase())) errados.push(nomes[i]);
    }
    if (!errados.length) return;
    console.warn(`   ⚠️ Login não ficou preenchido (${errados.join(", ")}), tentativa ${tentativa}/3.`);
  }
  // nunca mostrar os valores no log
  throw new Error(`Login SSW falhou: não consegui preencher ${errados.join(", ")}.`);
}

// ---------------- defesa contra bloqueio do usuário (03/12/2026) ----------------
// O SSW bloqueia o usuário depois de 3 senhas erradas, e todos os robôs usam o MESMO usuário:
// um robô com senha velha no .env derrubava todos (03/12: Robô CTRCs repetiu 3x em 5 min).
// Se o SSW responder "Login inválido"/"bloqueado", o robô NÃO tenta de novo: grava a trava
// abaixo e MATA o processo (sem retry do chamador). Enquanto a trava existir, nenhum robô desta
// pasta tenta logar. Corrigir SITE_* no .env e apagar o arquivo para liberar.
const TRAVA_LOGIN = () => path.resolve(process.cwd(), "LOGIN_SSW_TRAVADO.txt");
const ERRO_CREDENCIAL = /login inv[aá]lido|bloquead|senha inv[aá]lida|senha incorreta|usu[aá]rio inv[aá]lido/i;
const SAIDA_LOGIN_TRAVADO = 3;

function matarPorLoginTravado(motivo) {
  console.error("🛑 LOGIN SSW TRAVADO — robô parado para não bloquear o usuário.");
  console.error(`   ${motivo}`);
  console.error(`   Corrija SITE_USER/SITE_PASS no .env e apague ${TRAVA_LOGIN()} para liberar.`);
  process.exit(SAIDA_LOGIN_TRAVADO);
}

function conferirTravaLogin() {
  if (!fs.existsSync(TRAVA_LOGIN())) return;
  const conteudo = fs.readFileSync(TRAVA_LOGIN(), "utf8").trim();
  matarPorLoginTravado(`Trava existente, nenhuma tentativa feita. ${conteudo}`);
}

function travarLogin(mensagemSsw) {
  const linha = `${new Date().toISOString()} | usuário ${process.env.SITE_USER ?? "?"} | SSW: ${mensagemSsw}`;
  try { fs.writeFileSync(TRAVA_LOGIN(), linha + "\n", "utf8"); } catch {}
  matarPorLoginTravado(linha);
}

async function loginDireto(page) {
  const { SITE_DOMINIO, SITE_CPF, SITE_USER, SITE_PASS } = process.env;
  if (!SITE_DOMINIO || !SITE_CPF || !SITE_USER || !SITE_PASS) {
    throw new Error("SSW_LOGIN_DIRETO=1 mas faltam no .env: SITE_DOMINIO, SITE_CPF, SITE_USER, SITE_PASS");
  }
  conferirTravaLogin();

  try {
    console.log("1) Abrindo login SSW (login direto, sem sessão compartilhada)...");
    const resp = await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded" });
    const ipVisto = await page.locator("#cablnk").innerText({ timeout: 5000 }).catch(() => "?");
    console.log(`   HTTP ${resp ? resp.status() : "?"} · SSW vê o ${ipVisto.replace(/\s+/g, " ").trim()}`);

    // Tela ssw0422 (versão 23/11/26): f1 domínio, f2 CPF, f3 usuário, f4 senha,
    // f5 = código SMS (escondido até o SSW pedir), ► = a#6, #recap = reCAPTCHA.
    // só digita depois do load e do foco automático da página
    await page.waitForLoadState("load", { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);

    console.log("2) Preenchendo login SSW...");
    await preencherLogin(page, [SITE_DOMINIO, SITE_CPF, SITE_USER, SITE_PASS]);

    console.log("3) Clicando entrar...");
    await page.locator('a[id="6"]').click();

    // Depois do ►: menu, ou SMS / reCAPTCHA / erro na mesma tela.
    let menu = null;
    for (let i = 0; i < 40 && !menu; i++) {
      if (page.url().includes("/bin/menu01")) menu = await acharFrameComOpcao(page);
      if (menu) break;

      const erro = (await page.locator("#errormsglabel").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      if (erro && (await page.locator("#errormsg").isVisible().catch(() => false))) {
        if (ERRO_CREDENCIAL.test(erro)) {
          await salvarFalhaLogin(page);
          travarLogin(erro); // não volta: mata o processo
        }
        throw new Error(`Login SSW falhou: ${erro}`);
      }
      if (await page.locator('input[id="5"]').isVisible().catch(() => false))
        throw new Error("SSW pediu o CÓDIGO POR SMS: o IP do servidor não está liberado (fazer o login com SMS pelo túnel).");
      if ((await page.locator("#recap iframe").count().catch(() => 0)) > 0)
        throw new Error("SSW pediu reCAPTCHA: o IP do servidor não está liberado.");

      await page.waitForTimeout(500);
    }
    if (!menu) throw new Error(`Login SSW não abriu o menu. URL atual: ${page.url()}`);

    await page.locator("text=Aguarde").first().waitFor({ state: "hidden", timeout: 30000 }).catch(() => {});
    console.log("4) Logado no SSW (login direto). URL:", page.url());
    return page;
  } catch (e) {
    await salvarFalhaLogin(page);
    throw e;
  }
}

// Coloca a sessão no contexto da página e abre o menu principal (no lugar do login).
// Com SSW_LOGIN_DIRETO=1 faz o login com usuário/senha (ver acima).
async function entrarComSessaoSsw(page) {
  if (loginDiretoLigado()) return loginDireto(page);

  const { capturaId, storageState } = await obterSessaoSsw();
  capturaAtual = capturaId;

  await page.context().addCookies(storageState.cookies || []);

  console.log("1) Abrindo o SSW com a sessão compartilhada...");
  await page.goto(MENU_URL, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});

  let menu = null;
  for (let i = 0; i < 30 && !menu; i++) {
    if (!page.url().includes("/bin/menu01")) break; // caiu no login = sessão recusada
    menu = await acharFrameComOpcao(page);
    if (!menu) await page.waitForTimeout(500);
  }

  if (!menu) {
    const motivo = `O SSW não aceitou a sessão (abriu ${page.url()}).`;
    await avisarExpirada(motivo);
    throw new SessaoSswExpirada(`SESSÃO SSW EXPIRADA: ${motivo} Autentique pelo DAGO (Rodar robôs).`);
  }

  // espera o "Aguarde..." do menu sumir antes de digitar a opção
  await page.locator("text=Aguarde").first().waitFor({ state: "hidden", timeout: 30000 }).catch(() => {});
  console.log("2) SSW aberto com a sessão. URL:", page.url());
  return page;
}

// Devolve os cookies atualizados à API (só vale se ainda for a mesma captura).
async function renovarSessaoSsw(context) {
  if (!capturaAtual) return;
  try {
    const storageState = await context.storageState();
    const res = await chamar("POST", "robo/sessao/renovar", { capturaId: capturaAtual, storageState });
    if (res.ok) gravarCache({ capturaId: capturaAtual, storageState });
  } catch {}
}

// Progresso para a barra do DAGO. Nunca derruba o robô.
async function reportarProgresso(execucao, etapa, status, mensagem, etapas) {
  try {
    await chamar("POST", "robo/progresso", {
      execucao,
      etapa,
      status,
      mensagem: mensagem ? String(mensagem).slice(0, 500) : undefined,
      etapas,
    });
  } catch {}
}

module.exports = {
  entrarComSessaoSsw,
  renovarSessaoSsw,
  reportarProgresso,
  avisarExpirada,
  SessaoSswExpirada,
  MENU_URL,
};
