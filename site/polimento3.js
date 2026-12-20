/* Polimento 3: abas com destaque que desliza, tabelas legíveis no celular, movimento reduzido completo. */
(() => {
  if (window.__polimento3) return; window.__polimento3 = true;
  const css = `
.segmentos.com-ind { position: relative; }
.segmentos.com-ind > button { position: relative; z-index: 1; }
.segmentos.com-ind > button[aria-selected="true"], .segmentos.com-ind > button[aria-checked="true"] { background: transparent; box-shadow: none; }
.seg-ind { position: absolute; left: 0; top: 0; z-index: 0; pointer-events: none; border-radius: 8px; background: var(--sup);
  box-shadow: var(--sombra-1), 0 0 0 1px var(--linha);
  transform: translate(var(--x, 0px), var(--y, 0px)); width: var(--w, 0px); height: var(--h, 0px);
  transition: transform 260ms var(--ease-out), width 260ms var(--ease-out), height 260ms var(--ease-out), opacity 150ms ease; }
@media (max-width: 600px) {
  table.tabela thead, table.tab-fontes thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  table.tabela, table.tabela tbody, table.tabela tr, table.tabela td,
  table.tab-fontes, table.tab-fontes tbody, table.tab-fontes tr, table.tab-fontes td { display: block; width: 100%; }
  table.tabela tr, table.tab-fontes tr { padding: 10px 0; border-top: 1px solid var(--linha); }
  table.tabela tbody tr:first-child, table.tab-fontes tbody tr:first-child { border-top: 0; }
  table.tabela td, table.tab-fontes td { border: 0; padding: 3px 14px; white-space: normal; }
  table.tabela td:nth-child(3) { display: block; }
  table.tabela td:empty, table.tab-fontes td:empty { display: none; }
  table.tabela td[data-label], table.tab-fontes td[data-label] { display: grid; grid-template-columns: 96px minmax(0, 1fr); column-gap: 10px; align-items: baseline; }
  table.tabela td[data-label]::before, table.tab-fontes td[data-label]::before { content: attr(data-label); font-size: 12px; font-weight: 600; color: var(--tx-3); }
  table.tabela td:first-child, table.tab-fontes td:first-child { display: block; font-size: 15px; padding-bottom: 4px; }
  table.tabela td:first-child::before, table.tab-fontes td:first-child::before { display: none; }
  table.tabela td.vazia, table.tab-fontes td.vazia { display: none; }
  table.tabela td[data-label] > *, table.tab-fontes td[data-label] > * { justify-self: start; }
  .tabela-wrap, .tabela-rolagem { overflow-x: visible; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 1ms !important; scroll-behavior: auto !important; }
  .seg-ind { transition: none !important; }
}`;
  const st = document.createElement("style"); st.id = "polimento3"; st.textContent = css; document.head.appendChild(st);

  const ultima = new Map();
  const chave = (g) => g.id || g.getAttribute("aria-label") ||
    [...g.children].filter((b) => b.tagName === "BUTTON").map((b) => Object.values(b.dataset).join(":") || (b.textContent.trim().split(/\s/)[0] || "")).join("|");
  const aplicar = (ind, r) => { ind.style.setProperty("--x", r.x + "px"); ind.style.setProperty("--y", r.y + "px"); ind.style.setProperty("--w", r.w + "px"); ind.style.setProperty("--h", r.h + "px"); };
  const ro = "ResizeObserver" in window ? new ResizeObserver((es) => es.forEach((e) => { const t = e.target, tam = Math.round(e.contentRect.width) + "x" + Math.round(e.contentRect.height); if (t.__tam === undefined) { t.__tam = tam; return; } if (t.__tam !== tam) { t.__tam = tam; posicionar(t, false); } })) : null;

  function posicionar(g, animar = true) {
    const sel = g.querySelector(':scope > button[aria-selected="true"], :scope > button[aria-checked="true"]');
    let ind = g.querySelector(":scope > .seg-ind");
    if (!sel) { if (ind) ind.style.opacity = "0"; return; }
    if (!sel.offsetWidth) return;
    const r = { x: sel.offsetLeft, y: sel.offsetTop, w: sel.offsetWidth, h: sel.offsetHeight };
    const k = chave(g);
    if (!ind) {
      ind = document.createElement("span"); ind.className = "seg-ind"; ind.setAttribute("aria-hidden", "true");
      g.appendChild(ind); g.classList.add("com-ind"); if (ro) ro.observe(g);
      const ant = ultima.get(k);
      ind.style.transition = "none"; aplicar(ind, ant && animar ? ant : r); void ind.offsetWidth; ind.style.transition = "";
    } else if (!animar) {
      ind.style.transition = "none"; aplicar(ind, r); void ind.offsetWidth; ind.style.transition = "";
      ultima.set(k, r); ind.style.opacity = ""; return;
    }
    ind.style.opacity = ""; aplicar(ind, r); ultima.set(k, r);
  }

  function rotular() {
    document.querySelectorAll("table.tabela, table.tab-fontes").forEach((t) => {
      const ths = [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim());
      if (!ths.length) return;
      t.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((td, i) => { if (td.tagName !== "TD") return; if (ths[i] && !td.dataset.label) td.dataset.label = ths[i]; td.classList.toggle("vazia", !td.textContent.trim() && !td.querySelector("img, svg, input, button")); }));
    });
  }

  let pend = false;
  const varrer = () => { pend = false; document.querySelectorAll(".segmentos").forEach((g) => posicionar(g)); rotular(); };
  const agendar = () => { if (!pend) { pend = true; queueMicrotask(varrer); } };
  new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected", "aria-checked"] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => document.querySelectorAll(".segmentos.com-ind").forEach((g) => posicionar(g, false)));
  agendar();
})();
