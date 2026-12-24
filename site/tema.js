// Aparência do site: clara, escura ou a do sistema; e menu lateral inteiro ou reduzido. Roda antes do estilo, para a página já abrir na cor certa.
// A escolha fica neste navegador ("radar-tema").
(function () {
  var K = "radar-tema", mq = matchMedia("(prefers-color-scheme: dark)"), imprimindo = false, raiz = document.documentElement;
  function ler() { try { var v = localStorage.getItem(K); return v === "claro" || v === "escuro" ? v : "auto"; } catch (e) { return "auto"; } }
  function aplicar() { var v = ler(); raiz.dataset.theme = !imprimindo && (v === "escuro" || (v === "auto" && mq.matches)) ? "dark" : "light"; }
  aplicar();
  try { if (localStorage.getItem("radar-menu") === "curto") raiz.dataset.menu = "curto"; } catch (e) { /* sem armazenamento */ }
  mq.addEventListener("change", aplicar);
  addEventListener("storage", function (e) { if (e.key === K) aplicar(); });
  // Impressão e PDF saem sempre no claro.
  addEventListener("beforeprint", function () { imprimindo = true; aplicar(); });
  addEventListener("afterprint", function () { imprimindo = false; aplicar(); });
  window.RadarTema = {
    get valor() { return ler(); },
    mudar: function (v) {
      try { if (v === "auto") localStorage.removeItem(K); else localStorage.setItem(K, v); } catch (e) { /* sem armazenamento */ }
      if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(aplicar); else aplicar();
    },
  };
})();
