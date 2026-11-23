// testarSessao.js — só confere se a sessão salva abre o menu do SSW (não roda nada).
//   node testarSessao.js
require("dotenv").config();
const { chromium } = require("playwright");
const { abrirSessaoSsw } = require("./sessaoSsw");

(async () => {
  const browser = await chromium.launch({ headless: false, channel: "chromium" });
  try {
    const { page } = await abrirSessaoSsw(browser);
    console.log("✅ Sessão válida. Menu:", page.url());
  } catch (e) {
    console.error("❌", e?.message || e);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
})();
