// ssw_base_baixa.js  (Robô da BASE DE BUSCA DA BAIXA - opção 455 / ssw0230)
// Traz TODOS os CTRCs da Dago (todas as unidades, todos os tipos) só para o serviço de baixa achar
// o CTRC pela NF. NÃO substitui ssw.js/ctb/rec/vix: aqueles alimentam a tabela de CTRCs do painel.
//
// Fluxo: SSW -> unidade MTZ no menu (com outra unidade a 455 abre filtrada nela) -> opção 455
//   -> período de autorização + Liquidação X + Excel + dados complementares B, F, A
//   -> fila 156 -> baixa -> confere o arquivo -> POST /api/baixa-comprovante/base-ctrc/importar
//
// A 455 aceita no máximo 31 dias, então o período é dividido em janelas de 31 dias:
//   - 1ª execução boa do dia: 3 janelas (93 dias), p/ atualizar entrega/escaneado dos mais antigos
//   - demais execuções do dia: 1 janela (últimos 31 dias)
//
// Uso:
//   node ssw_base_baixa.js                normal (é o que o rodar_todos chama)
//   node ssw_base_baixa.js --janelas=6    carga inicial (186 dias)
//   node ssw_base_baixa.js --so-baixar    teste: baixa e confere, sem enviar para a API
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const fs = require("fs");
const { chromium } = require("playwright");
const { subirBaseCtrcBaixa } = require("./dagoApi");
const { limparDownloads } = require("./limparDownloads");
const { abrirSessaoSsw, salvarSessaoSsw, definirUnidadeMenu } = require("./sessaoSsw");

const DIAS_JANELA = 31;
const JANELAS_COMPLETA = 3;
const MARCA_COMPLETA = path.join(__dirname, ".base-baixa-completa"); // dia da última execução completa

const COLUNAS_OBRIGATORIAS = [
  "Serie/Numero CTRC", "Tipo do Documento", "Praca Expedidora", "Data de Emissao", "CNPJ Remetente",
  "Cliente Remetente", "Cliente Destinatario", "Unidade Receptora", "Numero da Nota Fiscal",
  "Codigo da Ultima Ocorrencia", "Data da Entrega Realizada", "Data do Cancelamento", // B
  "Notas Fiscais",               // F
  "Ultimo Romaneio",             // A
];

// ================= LOG / DEBUG =================
function ligarLog() {
  const dir = path.join(process.cwd(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  const arquivo = path.join(dir, `robobasebaixa_${new Date().toISOString().slice(0, 10)}.log`);

  const gravar = (nivel, args) => {
    const msg = args.map((a) => (typeof a === "string" ? a : a?.stack || JSON.stringify(a))).join(" ");
    const hora = new Date().toISOString().replace("T", " ").substring(0, 19);
    try { fs.appendFileSync(arquivo, `[${hora}] [${nivel}] ${msg}\n`); } catch {}
  };

  for (const [metodo, nivel] of [["log", "INFO"], ["warn", "WARN"], ["error", "ERROR"]]) {
    const original = console[metodo].bind(console);
    console[metodo] = (...args) => { gravar(nivel, args); original(...args); };
  }
  for (const evento of ["uncaughtException", "unhandledRejection"]) {
    process.on(evento, (err) => { console.error("FATAL", err); process.exit(1); });
  }
}

const DEBUG = String(process.env.DEBUG ?? "").trim() === "1";
async function debugScreenshot(page, nome) {
  if (!DEBUG) return;
  fs.mkdirSync("debug", { recursive: true });
  await page.screenshot({ path: path.join("debug", nome), fullPage: true }).catch(() => {});
}

// ================= DATAS =================
// "Hoje" no fuso do Brasil (o servidor roda em UTC), como meia-noite UTC p/ somar dias sem surpresa.
function hojeBR(agora = new Date()) {
  const iso = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(agora);
  return new Date(`${iso}T00:00:00Z`);
}

const somarDias = (data, dias) => new Date(data.getTime() + dias * 24 * 60 * 60 * 1000);
const partes = (data) => {
  const [a, m, d] = data.toISOString().slice(0, 10).split("-");
  return { d, m, a: a.slice(2) };
};
const ddMMyy = (data) => { const { d, m, a } = partes(data); return `${d}${m}${a}`; };
const comBarra = (data) => { const { d, m, a } = partes(data); return `${d}/${m}/${a}`; };

// Janelas de 31 dias (contando o primeiro e o último), da mais nova p/ a mais antiga, sem buraco.
function montarJanelas(hoje, quantidade) {
  return Array.from({ length: quantidade }, (_, i) => {
    const fim = somarDias(hoje, -DIAS_JANELA * i);
    return { inicio: somarDias(fim, -(DIAS_JANELA - 1)), fim };
  });
}

// Hora da fila 156 é de Brasília (UTC-3), seja qual for o fuso da máquina.
function parseHoraFila(s) {
  const m = s.match(/(\d{2})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, dd, mm, yy, HH, MM, SS] = m.map(Number);
  return Date.UTC(2000 + yy, mm - 1, dd, HH + 3, MM, SS);
}

// ================= CONFERÊNCIA DO ARQUIVO =================
// Falha aqui = nada vai para a API. Pega relatório de outro robô, filtro errado e unidade errada.
function conferirArquivo(arquivo, janela) {
  const linhas = fs.readFileSync(arquivo, "latin1").split(/\r?\n/);

  const periodo = `PERIODO DE AUTORIZ: ${comBarra(janela.inicio)} A ${comBarra(janela.fim)}`;
  if (!linhas[0].includes(periodo)) {
    throw new Error(`Arquivo não é da janela pedida (esperado "${periodo}"). Título: ${linhas[0].slice(0, 200)}`);
  }
  if (linhas[0].includes("PERIODO DE EMISSAO")) {
    throw new Error("Arquivo saiu com filtro de emissão; a base usa só o período de autorização.");
  }

  const iCabecalho = linhas.findIndex((l) => l.includes("Serie/Numero CTRC"));
  if (iCabecalho < 0) throw new Error("Arquivo sem o cabeçalho da 455 em Excel (Arquivo = E foi aplicado?).");

  const cabecalho = linhas[iCabecalho].split(";").map((c) => c.trim());
  const faltando = COLUNAS_OBRIGATORIAS.filter((c) => !cabecalho.includes(c));
  if (faltando.length) throw new Error(`Colunas faltando no arquivo da 455: ${faltando.join(", ")}`);

  const iNumero = cabecalho.indexOf("Serie/Numero CTRC");
  const iExpedidora = cabecalho.indexOf("Praca Expedidora");
  const iReceptora = cabecalho.indexOf("Unidade Receptora");
  const docs = linhas.slice(iCabecalho + 1).map((l) => l.split(";")).filter((r) => r[iNumero]?.trim());
  if (!docs.length) throw new Error("Arquivo da 455 veio sem nenhum CTRC.");

  // Se uma mesma unidade está em TODAS as linhas (expedindo ou recebendo), a 455 saiu filtrada nela.
  const unidades = (r) => [r[iExpedidora], r[iReceptora]].map((u) => (u ?? "").trim().slice(0, 3));
  const filtrada = unidades(docs[0]).find((u) => u && docs.every((r) => unidades(r).includes(u)));
  if (filtrada) throw new Error(`A 455 saiu só com a unidade ${filtrada}: o menu não estava em MTZ.`);

  return docs.length;
}

// ================= TELAS DO SSW =================
async function frameCom(page, seletor, timeoutMs = 30000) {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    for (const fr of page.frames()) {
      if ((await fr.locator(seletor).count().catch(() => 0)) > 0) return fr;
    }
    await page.waitForTimeout(200);
  }
  return null;
}

async function esperarJanelaNova(context, seletor, existentes, timeoutMs = 45000) {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    for (const p of context.pages()) {
      if (existentes.has(p)) continue;
      for (const fr of p.frames()) {
        if ((await fr.locator(seletor).count().catch(() => 0)) > 0) return p;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

async function preencher(page, id, valor, nome) {
  const campo = page.locator(`input[id="${id}"]`).first();
  await campo.waitFor({ state: "visible", timeout: 30000 });
  await campo.click({ clickCount: 3 });
  await campo.fill(valor);
  const ficou = await campo.inputValue();
  if (ficou !== valor) throw new Error(`455: campo ${nome} não aceitou "${valor}" (ficou "${ficou}").`);
}

async function abrirOpcao455(context, menu) {
  const existentes = new Set(context.pages());
  const frame = await frameCom(menu, 'input[name="f3"]');
  if (!frame) throw new Error("Campo Opção (f3) do menu não encontrado.");

  const opcao = frame.locator('input[name="f3"]').first();
  await opcao.click({ force: true }).catch(() => {});
  await opcao.fill("455"); // de uma vez: digitar tecla a tecla pode abrir a opção duas vezes
  await opcao.press("Tab").catch(() => {});

  const p455 = await esperarJanelaNova(context, 'input[id="9"]', existentes);
  if (!p455) throw new Error("A opção 455 não abriu.");
  await p455.waitForLoadState("load").catch(() => {});
  return p455;
}

// Aviso "Abrir a opção 156 agora". Se não vier, devolve a mensagem que o SSW mostrou.
async function abrirFila156(context, p455) {
  const existentes = new Set(context.pages());
  const seletor = 'a:has-text("Abrir a opção 156")';
  const frame = await frameCom(p455, seletor);
  if (!frame) {
    const msg = (await p455.locator("#errormsg").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    await debugScreenshot(p455, "debug_basebaixa_sem_aviso.png");
    throw new Error(`Aviso "Abrir a opção 156" não apareceu.${msg ? ` SSW: ${msg}` : ""}`);
  }
  await frame.locator(seletor).first().click();

  const p156 = await esperarJanelaNova(context, 'a:has-text("Atualizar")', existentes);
  if (!p156) throw new Error("A fila 156 não abriu.");
  return p156;
}

// O download pode sair na própria janela da fila ou numa aba nova que abre e fecha logo.
function capturarDownload(context, acionar, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const ouvidas = new Set();
    const ouvir = (p) => { ouvidas.add(p); p.on("download", aoBaixar); };
    const encerrar = (fn, valor) => {
      clearTimeout(timer);
      context.off("page", ouvir);
      for (const p of ouvidas) p.off("download", aoBaixar);
      fn(valor);
    };
    const aoBaixar = (download) => encerrar(resolve, download);
    const timer = setTimeout(() => encerrar(reject, new Error("Cliquei em Baixar na fila 156 e o download não veio.")), timeoutMs);

    for (const p of context.pages()) ouvir(p);
    context.on("page", ouvir);
    Promise.resolve().then(acionar).catch((e) => encerrar(reject, e));
  });
}

// Espera a linha da 455 deste usuário virar "Baixar". minSeq = linha da janela anterior, já baixada.
async function baixarDaFila(context, p156, { disparoMs, usuario, minSeq, timeoutMs = 300000 }) {
  const atualizar = p156.locator('a:has-text("Atualizar")').first();
  const limite = Date.now() + timeoutMs;

  while (Date.now() < limite) {
    await atualizar.click().catch(() => {});
    await p156.waitForTimeout(500);

    const linhas = p156.locator("table tr");
    const total = await linhas.count();
    let alvo = null;

    for (let i = 1; i < total; i++) {
      const linha = linhas.nth(i);
      const celulas = (await linha.locator("td").allInnerTexts().catch(() => [])).map((t) => t.trim());
      if (celulas.length < 7 || !celulas[1].includes("455")) continue;

      const seq = Number(celulas[0]);
      const quando = parseHoraFila(celulas[2]);
      if (!Number.isFinite(seq) || seq <= minSeq) continue;
      if (!quando || quando < disparoMs - 2 * 60 * 1000) continue;
      if (celulas[3].toLowerCase() !== usuario.toLowerCase()) continue;
      if (!alvo || seq > alvo.seq) alvo = { seq, linha };
    }

    const baixar = alvo?.linha.locator('a:has-text("Baixar")');
    if (baixar && (await baixar.count())) {
      const download = await capturarDownload(context, () => baixar.first().click()).catch(async (e) => {
        fs.mkdirSync("debug", { recursive: true });
        await p156.screenshot({ path: path.join("debug", "falha_basebaixa_156.png"), fullPage: true }).catch(() => {});
        console.error("   Janelas abertas:", context.pages().map((p) => p.url()).join(" | "));
        throw e;
      });
      const dir = path.join(process.cwd(), "downloads");
      fs.mkdirSync(dir, { recursive: true });
      const arquivo = path.join(dir, `basebaixa_${download.suggestedFilename()}`);
      await download.saveAs(arquivo);
      return { arquivo, seq: alvo.seq };
    }

    await p156.waitForTimeout(2000);
  }
  throw new Error("Tempo esgotado esperando a 455 ficar pronta na fila 156.");
}

async function gerarJanela(context, menu, janela, { usuario, minSeq }) {
  const rotulo = `${comBarra(janela.inicio)} a ${comBarra(janela.fim)}`;
  console.log(`\n=== 455 base da baixa: autorização ${rotulo} ===`);

  const p455 = await abrirOpcao455(context, menu);

  await preencher(p455, 9, "", "emissão início");
  await preencher(p455, 10, "", "emissão fim");
  await preencher(p455, 11, ddMMyy(janela.inicio), "autorização início");
  await preencher(p455, 12, ddMMyy(janela.fim), "autorização fim");
  await preencher(p455, 21, "X", "Liquidação"); // X = inclui cancelados e substituídos
  await preencher(p455, 35, "E", "Arquivo");
  await preencher(p455, 37, "B", "Dados complementares 1"); // Ocorrências: entrega e cancelamento
  await preencher(p455, 38, "F", "Dados complementares 2"); // Notas Fiscais
  await preencher(p455, 39, "A", "Dados complementares 3"); // Manifesto/Romaneio: último romaneio
  await debugScreenshot(p455, "debug_basebaixa_filtros.png");

  const disparoMs = Date.now();
  await p455.locator('a[id="40"], input[id="40"], button[id="40"]').first().click();

  const p156 = await abrirFila156(context, p455);
  console.log("   Na fila 156, esperando ficar pronto...");
  const { arquivo, seq } = await baixarDaFila(context, p156, { disparoMs, usuario, minSeq });

  const total = conferirArquivo(arquivo, janela);
  console.log(`✅ ${rotulo}: ${total} documentos em ${path.basename(arquivo)}`);

  await p156.close().catch(() => {});
  await p455.close().catch(() => {});
  return { arquivo, seq };
}

// ================= EXECUÇÃO =================
function lerArgumentos(argv) {
  const janelas = argv.find((a) => a.startsWith("--janelas="));
  const n = janelas ? Number(janelas.split("=")[1]) : null;
  if (janelas && !(Number.isInteger(n) && n >= 1 && n <= 12)) throw new Error("--janelas deve ser de 1 a 12.");
  return { janelas: n, soBaixar: argv.includes("--so-baixar") };
}

function jaFezCompletaHoje(hoje) {
  try { return fs.readFileSync(MARCA_COMPLETA, "utf8").trim() === ddMMyy(hoje); } catch { return false; }
}

async function executar({ janelas, soBaixar }) {
  const usuario = process.env.SITE_USER ?? "";
  if (!usuario) throw new Error("SITE_USER ausente no .env do robô.");

  const hoje = hojeBR();
  const quantidade = janelas ?? (jaFezCompletaHoje(hoje) ? 1 : JANELAS_COMPLETA);
  const arquivos = [];

  const browser = await chromium.launch({ headless: false }); // SSW recusa headless (403)
  try {
    const { context, page } = await abrirSessaoSsw(browser);
    await definirUnidadeMenu(page, "MTZ");

    let minSeq = 0;
    for (const janela of montarJanelas(hoje, quantidade)) {
      const r = await gerarJanela(context, page, janela, { usuario, minSeq });
      arquivos.push(r.arquivo);
      minSeq = r.seq;
    }
    await salvarSessaoSsw(context).catch(() => {});
  } finally {
    await browser.close().catch(() => {});
  }

  if (soBaixar) {
    console.log("ℹ️ --so-baixar: nada foi enviado para a API.");
    return;
  }

  for (const arquivo of arquivos) await subirBaseCtrcBaixa(arquivo);
  if (quantidade >= JANELAS_COMPLETA) fs.writeFileSync(MARCA_COMPLETA, ddMMyy(hoje));
  console.log("✅ Base de busca da baixa atualizada.");
}

const MAX_TENTATIVAS = 3;
const INTERVALO_MS = 5 * 60 * 1000;

async function main() {
  ligarLog();
  const opcoes = lerArgumentos(process.argv.slice(2));
  limparDownloads(7, "basebaixa_");

  for (let tentativa = 1; ; tentativa++) {
    console.log(`🔁 Tentativa ${tentativa}/${MAX_TENTATIVAS} iniciada...`);
    try {
      await executar(opcoes);
      process.exit(0);
    } catch (err) {
      console.error(`❌ Erro na tentativa ${tentativa}:`, err);
      if (err?.sessaoExpirada) process.exit(2);
      if (tentativa >= MAX_TENTATIVAS || opcoes.soBaixar) {
        console.error("🛑 Limite de tentativas atingido. Abortando.");
        process.exit(1);
      }
      console.log("⏳ Aguardando 5 minutos antes da próxima tentativa...");
      await new Promise((r) => setTimeout(r, INTERVALO_MS));
    }
  }
}

if (require.main === module) main();

module.exports = { hojeBR, montarJanelas, ddMMyy, comBarra, parseHoraFila, conferirArquivo, lerArgumentos };
