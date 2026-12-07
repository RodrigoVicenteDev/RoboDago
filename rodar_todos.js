// rodar_todos.js
require("dotenv").config();
const { spawn } = require("child_process");
const path = require("path");
const { reportarProgresso } = require("./sessaoSswApi");

// arquivo -> nome da etapa na barra de progresso do DAGO (Rodar robôs)
const robos = [
  ["ssw.js", "GRU"],
  ["ssw_ctb.js", "CTB"],
  ["ssw_rec.js", "REC"],
  ["ssw_vix.js", "VIX"],
  ["ssw_coleta.js", "Coleta"],
  ["ssw_clientes467.js", "Clientes 467"], // Cadastro de clientes (467) -> /api/clientes-ssw/importar
  ["ssw_base_baixa.js", "Base da baixa"], // 455 de todas as unidades (MTZ). Por último: se falhar, não segura os outros
];
const ETAPAS = robos.map(([, nome]) => nome);
const EXECUCAO = "rododago";

function rodarRobo(arquivo) {
  return new Promise((resolve, reject) => {
    console.log(`\n🚀 Iniciando ${arquivo}...\n`);

    const processo = spawn("node", [path.join(__dirname, arquivo)], {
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

  for (const [arquivo, etapa] of robos) {
    await reportarProgresso(EXECUCAO, etapa, "rodando", null, ETAPAS);
    try {
      await rodarRobo(arquivo);
      await reportarProgresso(EXECUCAO, etapa, "ok");
    } catch (err) {
      console.error(`❌ Erro no robô ${arquivo}:`, err.message);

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
