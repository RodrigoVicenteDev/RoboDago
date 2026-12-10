// rodar_todos.js
require("dotenv").config();
const { spawn } = require("child_process");
const path = require("path");
const { reportarProgresso } = require("./sessaoSswApi");
const { listarUnidadesImport } = require("./dagoApi");

// Robôs fixos depois das 455 por unidade: [arquivo, nome da etapa no DAGO (Rodar robôs)]
const ROBOS_FIXOS = [
  ["ssw_coleta.js", "Coleta"],
  ["ssw_clientes467.js", "Clientes 467"], // Cadastro de clientes (467) -> /api/clientes-ssw/importar
  ["ssw_base_baixa.js", "Base da baixa"], // 455 de todas as unidades (MTZ). Por último: se falhar, não segura os outros
];

// Sem a lista da API (fora do ar ou tabela vazia) roda como antes: um arquivo por unidade com CNPJ fixo
const ROBOS_455_ANTIGOS = [
  ["ssw.js", "GRU"],
  ["ssw_ctb.js", "CTB"],
  ["ssw_rec.js", "REC"],
  ["ssw_vix.js", "VIX"],
];

// 455 por unidade = Parâmetros > Robô import CTRC (ssw_455.js SIGLA; o filtro de cliente é na API)
async function montarRobos() {
  try {
    const siglas = await listarUnidadesImport();
    if (siglas.length > 0) {
      console.log(`📋 Unidades da 455 (Parâmetros > Robô import CTRC): ${siglas.join(", ")}`);
      return [...siglas.map((s) => [["ssw_455.js", s], s]), ...ROBOS_FIXOS.map(([a, n]) => [[a], n])];
    }
    console.error("⚠️ Nenhuma unidade ativa em Parâmetros > Robô import CTRC: usando os robôs antigos.");
  } catch (err) {
    console.error("⚠️ Não consegui ler as unidades da 455 na API, usando os robôs antigos:", err.message);
  }
  return [...ROBOS_455_ANTIGOS, ...ROBOS_FIXOS].map(([a, n]) => [[a], n]);
}

const EXECUCAO = "rododago";

function rodarRobo([arquivo, ...args]) {
  return new Promise((resolve, reject) => {
    console.log(`\n🚀 Iniciando ${[arquivo, ...args].join(" ")}...\n`);

    const processo = spawn("node", [path.join(__dirname, arquivo), ...args], {
      stdio: "inherit",
      shell: true,
    });

    processo.on("close", (code) => {
      if (code === 0) {
        console.log(`\n✅ ${arquivo} finalizado com sucesso.\n`);
        resolve();
      } else {
        const err = new Error(`${arquivo} terminou com código ${code}`);
        err.code = code;
        reject(err);
      }
    });
  });
}

// Não entrou no SSW (os próximos também falhariam): 2 = sessão expirada, 3 = login travado, 4 = login falhou.
const CODIGOS_QUE_PARAM = [2, 3, 4];

(async () => {
  const falhas = [];
  const robos = await montarRobos();
  const ETAPAS = robos.map(([, nome]) => nome);

  for (const [arquivo, etapa] of robos) {
    await reportarProgresso(EXECUCAO, etapa, "rodando", null, ETAPAS);
    try {
      await rodarRobo(arquivo);
      await reportarProgresso(EXECUCAO, etapa, "ok");
    } catch (err) {
      console.error(`❌ Erro no robô ${arquivo.join(" ")}:`, err.message);

      const msg = err.code === 2
        ? "Sessão SSW expirada: autentique pelo DAGO (Rodar robôs)."
        : err.message;
      await reportarProgresso(EXECUCAO, etapa, "erro", msg);

      if (CODIGOS_QUE_PARAM.includes(err.code)) process.exit(1);
      falhas.push(etapa); // outro erro: segue para o próximo robô
    }
  }

  if (falhas.length) {
    console.error(`⚠️ Terminou com falha em: ${falhas.join(", ")}.`);
    process.exit(1);
  }
  console.log("🎉 Todos os robôs finalizaram.");
})();
