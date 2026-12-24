// Acesso ao site com usuário individual (Supabase) e sincronização dos dados salvos entre aparelhos.
//
// Como funciona:
//  1. Sem sessão, mostra a tela de entrada (e-mail e senha), com a opção de a própria pessoa criar a conta.
//  2. Com a sessão, grava o passe de acesso num cookie do próprio site; a função da Cloudflare
//     (functions/_middleware.js) confere esse passe antes de entregar o programa e os dados.
//  3. Busca os dados salvos da pessoa (Meu radar, salvos, pastas, anotações e preferências), coloca-os
//     no armazenamento do navegador e só então carrega o site (app.js). A cada alteração, o site avisa
//     este módulo, que envia a nova versão ao Supabase em poucos segundos.
//
// A chave publicável do Supabase é pública por natureza: a proteção dos dados vem das regras da tabela
// (cada pessoa só lê e grava a própria linha). Com o autocadastro ligado, qualquer pessoa com o endereço
// do site pode criar uma conta; para restringir, basta desligar "Allow new users to sign up" no Supabase.
(() => {
  "use strict";
  const CFG = {
    url: "https://zvyiqewdqpnmhueggawl.supabase.co", // Project URL, por exemplo https://abcd1234.supabase.co
    chave: "sb_publishable_xuuzZPNKPS0zv8fualiemA__PeWP-q1", // Publishable key (sb_publishable_...)
  };
  const DADOS = "radar-stj.v1";          // mesma chave usada pelo app.js
  const SESSAO = "radar-stj.sessao";     // sessão do Supabase (tokens)
  const DONO = "radar-stj.dono";         // de quem são os dados guardados neste navegador
  const PEND = "radar-stj.pendente";     // há alteração ainda não enviada (data/hora)
  const SINC = "radar-stj.sincronizado"; // versão (atualizado) da última sincronização
  const COOKIE = "radar_at";

  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* sem armazenamento */ } },
    json(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  };
  const agora = () => Math.floor(Date.now() / 1000);

  function carregarApp() {
    if (document.querySelector("script[data-app]")) return;
    const s = document.createElement("script");
    s.src = "app.js"; s.dataset.app = "1";
    s.onerror = () => {
      // O programa só é entregue com o passe válido; se falhar, a sessão expirou no meio do caminho.
      if (CFG.url) { limparSessao(); telaEntrada("Sua sessão expirou. Entre novamente."); }
    };
    document.body.appendChild(s);
  }

  // Ambiente de testes (computador local) ou site ainda sem o projeto configurado: sem tela de entrada.
  // (Nos testes do próprio login, a marca "radar-stj.testar-login" liga a tela também no computador local.)
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !ls.get("radar-stj.testar-login");
  if (!CFG.url || !CFG.chave || local) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", carregarApp); else carregarApp();
    return;
  }

  // ------------------------------------------------------------- Supabase (chamadas diretas)
  const AUTH = `${CFG.url}/auth/v1`;
  const REST = `${CFG.url}/rest/v1`;
  let S = ls.json(SESSAO); // { access_token, refresh_token, expires_at, user: { id, email } }

  async function chamar(url, { metodo = "GET", corpo, token, cab = {} } = {}) {
    const headers = { apikey: CFG.chave, ...cab };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (corpo !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(url, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo), cache: "no-store" });
    let j = null;
    try { j = await r.json(); } catch { /* resposta sem corpo */ }
    return { ok: r.ok, status: r.status, j };
  }

  function guardarSessao(j) {
    S = {
      access_token: j.access_token,
      refresh_token: j.refresh_token,
      expires_at: j.expires_at || agora() + (j.expires_in || 3600),
      user: { id: j.user?.id || S?.user?.id, email: j.user?.email || S?.user?.email },
    };
    ls.set(SESSAO, JSON.stringify(S));
    gravarCookie();
    agendarRenovacao();
  }
  function gravarCookie() {
    if (!S) return;
    const vida = Math.max(0, S.expires_at - agora());
    document.cookie = `${COOKIE}=${S.access_token}; Path=/; Max-Age=${vida}; Secure; SameSite=Strict`;
  }
  function limparSessao() {
    S = null;
    ls.del(SESSAO);
    document.cookie = `${COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Strict`;
    clearTimeout(timerRenov);
  }

  let timerRenov = 0;
  function agendarRenovacao() {
    clearTimeout(timerRenov);
    if (!S) return;
    const em = Math.max(5, S.expires_at - agora() - 120);
    timerRenov = setTimeout(() => renovar(true), em * 1000);
  }

  // Garante um passe válido; renova com o refresh token quando faltam menos de 2 minutos (ou se forçado).
  let renovando = null;
  function renovar(forcar = false) {
    if (!S?.refresh_token) return Promise.resolve(false);
    if (!forcar && S.expires_at - agora() > 120) { gravarCookie(); return Promise.resolve(true); }
    if (!renovando) {
      renovando = (async () => {
        try {
          const r = await chamar(`${AUTH}/token?grant_type=refresh_token`, { metodo: "POST", corpo: { refresh_token: S.refresh_token } });
          if (r.ok && r.j?.access_token) { guardarSessao(r.j); return true; }
          if (r.status >= 400 && r.status < 500) { limparSessao(); telaEntrada("Sua sessão terminou. Entre novamente."); }
          return false;
        } catch {
          return false; // sem conexão: tenta de novo mais tarde
        } finally { renovando = null; }
      })();
    }
    return renovando;
  }

  // -------------------------------------------------------------------- dados salvos
  const vazio = (o) => !o || Object.keys(o).every((k) => k === "vistoEm" || (Array.isArray(o[k]) ? !o[k].length : o[k] && typeof o[k] === "object" ? !Object.keys(o[k]).length : !o[k]));
  // União dos dados deste navegador com os da conta (só na primeira entrada neste navegador):
  // listas somam itens sem repetir; nos demais campos prevalece o que já estava na conta.
  function unir(conta, local) {
    if (Array.isArray(conta) && Array.isArray(local)) {
      const vistos = new Set(conta.map((x) => JSON.stringify(x)));
      return conta.concat(local.filter((x) => !vistos.has(JSON.stringify(x))));
    }
    if (conta && local && typeof conta === "object" && typeof local === "object" && !Array.isArray(conta) && !Array.isArray(local)) {
      const out = { ...local };
      for (const [k, v] of Object.entries(conta)) out[k] = k in local ? unir(v, local[k]) : v;
      return out;
    }
    return conta === undefined || conta === null ? local : conta;
  }

  async function lerConta() {
    const r = await chamar(`${REST}/preferencias?select=dados,atualizado&user_id=eq.${encodeURIComponent(S.user.id)}`, { token: S.access_token });
    if (!r.ok) throw new Error(`Supabase ${r.status}`);
    return Array.isArray(r.j) && r.j[0] ? r.j[0] : null;
  }
  async function gravarConta(dados) {
    const atualizado = new Date().toISOString();
    const r = await chamar(`${REST}/preferencias?on_conflict=user_id`, {
      metodo: "POST", token: S.access_token,
      cab: { Prefer: "resolution=merge-duplicates,return=minimal" },
      corpo: { user_id: S.user.id, dados, atualizado },
    });
    if (!r.ok) throw new Error(`Supabase ${r.status}`);
    ls.set(SINC, atualizado);
    return atualizado;
  }

  // Prepara os dados deste navegador antes de abrir o site.
  async function sincronizarEntrada() {
    const uid = S.user.id;
    const dono = ls.get(DONO);
    const local = ls.json(DADOS);
    const conta = await lerConta();
    let final;
    if (dono === uid && ls.get(PEND)) {
      final = local || {};                         // alteração feita aqui ainda não enviada: vale a daqui
    } else if (!dono && !vazio(local)) {
      final = conta ? unir(conta.dados, local) : local; // primeira entrada neste navegador: leva o que já havia
    } else {
      final = conta ? conta.dados : (dono === uid ? local || {} : {});
    }
    ls.set(DADOS, JSON.stringify(final || {}));
    ls.set(DONO, uid);
    if (!conta || final !== conta.dados) {
      try { await gravarConta(final || {}); ls.del(PEND); } catch { ls.set(PEND, new Date().toISOString()); }
    } else {
      ls.set(SINC, conta.atualizado); ls.del(PEND);
    }
  }

  // Envio das alterações: o app.js chama RadarConta.alterou() a cada gravação; o envio sai após 2 s sem novas alterações.
  let timerEnvio = 0, enviando = null, ultimo = null;
  function alterou(o) {
    ultimo = o;
    ls.set(PEND, new Date().toISOString());
    clearTimeout(timerEnvio);
    timerEnvio = setTimeout(enviar, 2000);
  }
  async function enviar() {
    clearTimeout(timerEnvio);
    if (!S || !ls.get(PEND)) return true;
    if (enviando) return enviando;
    enviando = (async () => {
      try {
        if (!(await renovar())) return false;
        const dados = ultimo || ls.json(DADOS) || {};
        await gravarConta(dados);
        if (dados === ultimo || !ultimo) ls.del(PEND);
        estadoSinc("ok");
        return true;
      } catch {
        estadoSinc("erro");
        clearTimeout(timerEnvio);
        timerEnvio = setTimeout(enviar, 30000); // sem conexão: tenta de novo
        return false;
      } finally { enviando = null; }
    })();
    return enviando;
  }

  // Alterações feitas em outro aparelho enquanto esta aba estava aberta: entram direto no site.
  let conferido = 0, conferindo = false;
  async function conferirOutroAparelho() {
    if (!S || ls.get(PEND) || conferindo || Date.now() - conferido < 15000) return;
    conferido = Date.now();
    conferindo = true; // o foco e o retorno à aba disparam juntos: uma conferência por vez
    try {
      if (!(await renovar())) return;
      const c = await lerConta();
      if (c && ls.get(SINC) && c.atualizado > ls.get(SINC)) {
        if (ls.get(PEND)) return; // mudou algo aqui durante a consulta: vale o daqui
        ultimo = null; ls.set(DADOS, JSON.stringify(c.dados)); ls.set(SINC, c.atualizado);
        window.RadarApp?.receber(c.dados);
      }
    } catch { /* sem conexão */ } finally { conferindo = false; }
  }

  // --------------------------------------------------------------------------- telas
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICO = '<img src="data:image/png;base64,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" alt="" width="36" height="36">';

  // Tela de entrada com dois modos: "Entrar" (conta existente) e "Criar conta" (autocadastro com e-mail e senha).
  function telaEntrada(msg = "") {
    document.documentElement.classList.add("acesso-bloqueado");
    let el = document.getElementById("acesso");
    if (!el) {
      el = document.createElement("div");
      el.id = "acesso"; el.className = "acesso";
      el.innerHTML = `
        <form class="acesso-caixa" novalidate>
          <div class="acesso-marca"><span class="marca-ico marca-logo">${ICO}</span><span><b>Radar STJ · STF</b><small>Jurisprudência em movimento</small></span></div>
          <h1 data-modo-tit>Entrar</h1>
          <p class="acesso-sub" data-modo-sub>Use o seu e-mail e a sua senha. Na primeira vez, crie a sua conta.</p>
          <label>E-mail<input type="email" name="email" autocomplete="username" required autofocus></label>
          <label data-senha>Senha<input type="password" name="senha" autocomplete="current-password" required></label>
          <label data-so-criar hidden>Repita a senha<input type="password" name="rep" autocomplete="new-password"></label>
          <p class="acesso-msg" role="alert"></p>
          <button type="submit" class="btn btn-pri" data-modo-bt>Entrar</button>
          <p class="acesso-troca"><span data-modo-per>Ainda não tem conta?</span> <button type="button" class="acesso-link" data-trocar>Criar conta</button></p>
          <p class="acesso-troca" data-so-entrar><button type="button" class="acesso-link" data-esqueci>Esqueci minha senha</button></p>
        </form>`;
      const f = el.querySelector("form");
      f.addEventListener("submit", (ev) => (f.dataset.modo === "criar" ? criarConta(ev) : f.dataset.modo === "recuperar" ? pedirNovaSenha(ev) : entrar(ev)));
      el.querySelector("[data-trocar]").addEventListener("click", () => modoEntrada(f, f.dataset.modo && f.dataset.modo !== "entrar" ? "entrar" : "criar"));
      el.querySelector("[data-esqueci]").addEventListener("click", () => modoEntrada(f, "recuperar"));
      document.body.appendChild(el);
    }
    el.querySelector(".acesso-msg").textContent = msg;
    el.querySelector('input[name="email"]').focus();
  }
  const MODOS = {
    entrar: { tit: "Entrar", sub: "Use o seu e-mail e a sua senha. Na primeira vez, crie a sua conta.", bt: "Entrar", per: "Ainda não tem conta?", troca: "Criar conta" },
    criar: { tit: "Criar conta", sub: "Informe o seu e-mail e escolha uma senha de ao menos 8 caracteres. O Meu radar e os salvos ficarão guardados nesta conta.", bt: "Criar conta", per: "Já tem conta?", troca: "Entrar" },
    recuperar: { tit: "Esqueci minha senha", sub: "Informe o e-mail da sua conta. Enviaremos um link para você criar uma nova senha.", bt: "Enviar link", per: "Lembrou a senha?", troca: "Entrar" },
  };
  function modoEntrada(f, modo) {
    const m = MODOS[modo] || MODOS.entrar;
    f.dataset.modo = modo;
    f.querySelector("[data-modo-tit]").textContent = m.tit;
    f.querySelector("[data-modo-sub]").textContent = m.sub;
    f.querySelector("[data-modo-bt]").textContent = m.bt;
    f.querySelector("[data-modo-per]").textContent = m.per;
    f.querySelector("[data-trocar]").textContent = m.troca;
    f.querySelector("[data-so-criar]").hidden = modo !== "criar";
    f.querySelector("[data-senha]").hidden = modo === "recuperar";
    f.querySelector("[data-so-entrar]").hidden = modo !== "entrar";
    f.senha.autocomplete = modo === "criar" ? "new-password" : "current-password";
    f.querySelector(".acesso-msg").textContent = "";
    f.querySelector(".acesso-msg").classList.remove("ok");
    f.email.focus();
  }
  const rotuloBt = (f) => (MODOS[f.dataset.modo] || MODOS.entrar).bt;

  // "Esqueci minha senha": o Supabase envia um link ao e-mail; ao clicar, a pessoa volta ao site já
  // identificada e define a nova senha (ver lerRetornoDoEmail). A resposta é a mesma exista ou não a conta.
  async function pedirNovaSenha(ev) {
    ev.preventDefault();
    const f = ev.currentTarget, bt = f.querySelector("[data-modo-bt]"), msg = f.querySelector(".acesso-msg");
    const email = f.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = "Informe um e-mail válido."; return; }
    bt.disabled = true; bt.textContent = "Enviando…"; msg.textContent = ""; msg.classList.remove("ok");
    try {
      const r = await chamar(`${AUTH}/recover?redirect_to=${encodeURIComponent(location.origin + "/")}`, { metodo: "POST", corpo: { email } });
      if (r.ok) { msg.classList.add("ok"); msg.textContent = "Se houver uma conta com este e-mail, enviamos um link para criar uma nova senha. Confira a caixa de entrada e o spam."; }
      else msg.textContent = r.status === 429 ? "Muitos pedidos em pouco tempo. Aguarde alguns minutos e tente de novo." : "Não foi possível enviar o link agora. Tente de novo em instantes.";
    } catch {
      msg.textContent = "Sem conexão com o servidor de acesso. Confira a internet e tente de novo.";
    } finally { bt.disabled = false; bt.textContent = rotuloBt(f); }
  }

  // Volta do link enviado por e-mail (#access_token=...&type=recovery, ou #error=... se expirou).
  async function lerRetornoDoEmail() {
    const h = new URLSearchParams(location.hash.replace(/^#/, ""));
    const limparEndereco = () => history.replaceState(null, "", location.pathname + location.search);
    if (h.get("error") || h.get("error_code")) {
      limparEndereco();
      return { erro: /expired/i.test(h.get("error_code") || h.get("error_description") || "") ? "O link expirou ou já foi usado. Peça um novo em “Esqueci minha senha”." : "Não foi possível usar o link recebido. Peça um novo em “Esqueci minha senha”." };
    }
    if (!h.get("access_token") || !h.get("refresh_token")) return null;
    const tipo = h.get("type") || "";
    limparEndereco();
    const token = h.get("access_token");
    const u = await chamar(`${AUTH}/user`, { token });
    if (!u.ok || !u.j?.id) return { erro: "O link expirou ou já foi usado. Peça um novo em “Esqueci minha senha”." };
    guardarSessao({ access_token: token, refresh_token: h.get("refresh_token"), expires_at: Number(h.get("expires_at")) || undefined, expires_in: Number(h.get("expires_in")) || 3600, user: u.j });
    return { tipo };
  }
  function telaNovaSenha() {
    document.documentElement.classList.add("acesso-bloqueado");
    const el = document.createElement("div");
    el.id = "acesso"; el.className = "acesso";
    el.innerHTML = `
      <form class="acesso-caixa" novalidate>
        <div class="acesso-marca"><span class="marca-ico marca-logo">${ICO}</span><span><b>Radar STJ · STF</b><small>Jurisprudência em movimento</small></span></div>
        <h1>Nova senha</h1>
        <p class="acesso-sub">Conta: ${esc(S?.user?.email)}. Escolha uma nova senha de ao menos 8 caracteres.</p>
        <label>Nova senha<input type="password" name="nova" autocomplete="new-password" required autofocus></label>
        <label>Repita a nova senha<input type="password" name="rep" autocomplete="new-password" required></label>
        <p class="acesso-msg" role="alert"></p>
        <button type="submit" class="btn btn-pri">Salvar e entrar</button>
      </form>`;
    el.querySelector("form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget, msg = f.querySelector(".acesso-msg"), bt = f.querySelector("button");
      if (f.nova.value.length < 8) { msg.textContent = "Use ao menos 8 caracteres."; return; }
      if (f.nova.value !== f.rep.value) { msg.textContent = "As duas senhas não conferem."; return; }
      bt.disabled = true; msg.textContent = "";
      try {
        if (!(await renovar())) { msg.textContent = "O link expirou. Peça um novo em “Esqueci minha senha”."; return; }
        const r = await chamar(`${AUTH}/user`, { metodo: "PUT", token: S.access_token, corpo: { password: f.nova.value } });
        if (!r.ok) { msg.textContent = /same|different/i.test(r.j?.msg || r.j?.message || r.j?.error_code || "") ? "A nova senha deve ser diferente da anterior." : "Não foi possível salvar a nova senha. Tente de novo."; return; }
        el.remove();
        await abrir();
        avisoTopo("Senha alterada.");
      } catch { msg.textContent = "Sem conexão. Tente de novo."; } finally { bt.disabled = false; }
    });
    document.body.appendChild(el);
    el.querySelector('input[name="nova"]').focus();
  }

  async function entrar(ev) {
    ev.preventDefault();
    const f = ev.currentTarget, bt = f.querySelector("[data-modo-bt]"), msg = f.querySelector(".acesso-msg");
    const email = f.email.value.trim(), senha = f.senha.value;
    if (!email || !senha) { msg.textContent = "Informe o e-mail e a senha."; return; }
    bt.disabled = true; bt.textContent = "Entrando…"; msg.textContent = "";
    try {
      const r = await chamar(`${AUTH}/token?grant_type=password`, { metodo: "POST", corpo: { email, password: senha } });
      if (!r.ok || !r.j?.access_token) {
        msg.textContent = r.status === 400 || r.status === 401 ? "E-mail ou senha incorretos. Se ainda não tem conta, clique em “Criar conta”." : r.status === 429 ? "Muitas tentativas. Aguarde alguns minutos e tente de novo." : "Não foi possível entrar agora. Tente de novo em instantes.";
        return;
      }
      guardarSessao(r.j);
      f.senha.value = "";
      await abrir();
    } catch {
      msg.textContent = "Sem conexão com o servidor de acesso. Confira a internet e tente de novo.";
    } finally { bt.disabled = false; bt.textContent = rotuloBt(f); }
  }

  async function criarConta(ev) {
    ev.preventDefault();
    const f = ev.currentTarget, bt = f.querySelector("[data-modo-bt]"), msg = f.querySelector(".acesso-msg");
    const email = f.email.value.trim(), senha = f.senha.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = "Informe um e-mail válido."; return; }
    if (senha.length < 8) { msg.textContent = "A senha deve ter ao menos 8 caracteres."; return; }
    if (senha !== f.rep.value) { msg.textContent = "As duas senhas não conferem."; return; }
    bt.disabled = true; bt.textContent = "Criando…"; msg.textContent = "";
    try {
      const r = await chamar(`${AUTH}/signup`, { metodo: "POST", corpo: { email, password: senha } });
      const erro = `${r.j?.code || ""} ${r.j?.error_code || ""} ${r.j?.msg || r.j?.message || ""}`;
      if (r.ok && r.j?.access_token) {
        guardarSessao(r.j);
        f.senha.value = ""; f.rep.value = "";
        await abrir();
        return;
      }
      if (r.ok) { msg.textContent = "Conta criada, mas o acesso ainda depende de confirmação. Fale com o administrador do site."; return; }
      msg.textContent = /already|exists|registered/i.test(erro) ? "Já existe uma conta com este e-mail. Clique em “Entrar”."
        : /weak|password/i.test(erro) ? "Senha fraca. Use ao menos 8 caracteres, misturando letras e números."
        : /signup.*disabled|not allowed/i.test(erro) ? "A criação de contas está desativada. Fale com o administrador do site."
        : r.status === 429 ? "Muitas tentativas. Aguarde alguns minutos e tente de novo."
        : "Não foi possível criar a conta agora. Tente de novo em instantes.";
    } catch {
      msg.textContent = "Sem conexão com o servidor de acesso. Confira a internet e tente de novo.";
    } finally { bt.disabled = false; bt.textContent = rotuloBt(f); }
  }

  async function abrir() {
    try {
      await sincronizarEntrada();
    } catch {
      // Sem acesso aos dados da conta: abre com o que houver neste navegador, se for desta pessoa.
      if (ls.get(DONO) !== S.user.id) { ls.set(DADOS, "{}"); ls.set(DONO, S.user.id); }
    }
    document.getElementById("acesso")?.remove();
    document.documentElement.classList.remove("acesso-bloqueado");
    carregarApp();
    montarConta();
  }

  async function sair() {
    await enviar();
    try { await chamar(`${AUTH}/logout?scope=local`, { metodo: "POST", token: S?.access_token }); } catch { /* sai mesmo assim */ }
    limparSessao();
    // Os dados salvos ficam na conta; neste navegador são apagados, para a próxima pessoa não os ver.
    for (const k of [DADOS, DONO, PEND, SINC]) ls.del(k);
    try { await caches.delete("radar-fixos"); } catch { /* sem Cache Storage */ }
    location.reload();
  }

  async function trocarSenha() {
    const fundo = document.createElement("div");
    fundo.className = "acesso acesso-modal";
    fundo.innerHTML = `
      <form class="acesso-caixa" novalidate>
        <h1>Trocar senha</h1>
        <p class="acesso-sub">Conta: ${esc(S?.user?.email)}</p>
        <label>Nova senha<input type="password" name="nova" autocomplete="new-password" minlength="8" required></label>
        <label>Repita a nova senha<input type="password" name="rep" autocomplete="new-password" minlength="8" required></label>
        <p class="acesso-msg" role="alert"></p>
        <div class="acesso-acoes"><button type="button" class="btn btn-claro" data-cancelar>Cancelar</button><button type="submit" class="btn btn-pri">Salvar</button></div>
      </form>`;
    const fechar = () => fundo.remove();
    fundo.addEventListener("click", (e) => { if (e.target === fundo || e.target.closest("[data-cancelar]")) fechar(); });
    fundo.addEventListener("keydown", (e) => { if (e.key === "Escape") fechar(); });
    fundo.querySelector("form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget, msg = f.querySelector(".acesso-msg"), bt = f.querySelector('button[type="submit"]');
      if (f.nova.value.length < 8) { msg.textContent = "Use ao menos 8 caracteres."; return; }
      if (f.nova.value !== f.rep.value) { msg.textContent = "As duas senhas não conferem."; return; }
      bt.disabled = true; msg.textContent = "";
      try {
        if (!(await renovar())) { msg.textContent = "Sessão expirada. Entre novamente."; return; }
        const r = await chamar(`${AUTH}/user`, { metodo: "PUT", token: S.access_token, corpo: { password: f.nova.value } });
        if (r.ok) { fechar(); avisoTopo("Senha alterada."); }
        else msg.textContent = r.j?.msg || r.j?.message || "Não foi possível trocar a senha.";
      } catch { msg.textContent = "Sem conexão. Tente de novo."; } finally { bt.disabled = false; }
    });
    document.body.appendChild(fundo);
    fundo.querySelector('input[name="nova"]').focus();
  }

  // Botão da conta no alto da página (computador e celular): e-mail, situação da sincronização, trocar senha e sair.
  function montarConta() {
    const alvo = () => document.querySelector("#topo .topo-in");
    const pronto = () => {
      const topo = alvo();
      if (!topo || document.getElementById("conta-bt")) return;
      const email = S?.user?.email || "";
      const wrap = document.createElement("div");
      wrap.className = "conta";
      const inicial = esc((email[0] || "?").toUpperCase()), dominio = email.split("@")[1] || "";
      wrap.innerHTML = `
        <button type="button" class="conta-bt" id="conta-bt" aria-haspopup="menu" aria-expanded="false" aria-label="Sua conta" title="Sua conta">${inicial}</button>
        <div class="conta-menu" role="menu" hidden>
          <div class="conta-cab"><span class="conta-av" aria-hidden="true">${inicial}</span><div><p class="conta-email" title="${esc(email)}">${esc(email.split("@")[0])}<small>@${esc(dominio)}</small></p><p class="conta-sinc" id="conta-sinc">Sincronizado</p></div></div>
          <a role="menuitem" href="#salvos" data-conta="ir"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>Salvos</a>
          <a role="menuitem" href="#sobre?s=novidades" data-conta="ir"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 18-5v12L3 14z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>Novidades do site</a>
          <div class="conta-tema" role="group" aria-label="Aparência"><button type="button" role="menuitemradio" data-tema="claro" aria-checked="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>Claro</button><button type="button" role="menuitemradio" data-tema="escuro" aria-checked="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/></svg>Escuro</button><button type="button" role="menuitemradio" data-tema="auto" aria-checked="false"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></svg>Auto</button></div>
          <button type="button" role="menuitem" data-conta="senha"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>Trocar senha</button>
          <hr>
          <button type="button" role="menuitem" data-conta="sair"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>Sair</button>
        </div>`;
      const bt = wrap.querySelector(".conta-bt"), menu = wrap.querySelector(".conta-menu");
      const marcarTema = () => menu.querySelectorAll("[data-tema]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.tema === (window.RadarTema?.valor || "auto"))));
      marcarTema();
      const abrirMenu = (sim) => { if (menu.hidden !== sim) return; menu.hidden = !sim; bt.setAttribute("aria-expanded", String(sim)); };
      bt.addEventListener("click", (e) => { e.stopPropagation(); abrirMenu(menu.hidden); });
      document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) abrirMenu(false); });
      wrap.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { abrirMenu(false); bt.focus(); return; }
        if (menu.hidden || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
        e.preventDefault(); const l = [...menu.querySelectorAll("[role^=menuitem]")], k = l.indexOf(document.activeElement);
        l[(k + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length].focus();
      });
      menu.addEventListener("click", (e) => {
        const tm = e.target.closest("[data-tema]")?.dataset.tema;
        if (tm) { window.RadarTema?.mudar(tm); marcarTema(); return; }
        const a = e.target.closest("[data-conta]")?.dataset.conta;
        if (!a) return;
        abrirMenu(false);
        if (a === "sair") sair(); else if (a === "senha") trocarSenha();
      });
      topo.appendChild(wrap);
      estadoSinc(ls.get(PEND) ? "pend" : "ok");
    };
    if (alvo()) pronto(); else document.addEventListener("DOMContentLoaded", pronto);
  }
  function estadoSinc(e) {
    const el = document.getElementById("conta-sinc");
    if (!el) return;
    el.textContent = e === "erro" ? "Sem conexão" : e === "pend" ? "Sincronizando…" : "Sincronizado";
    el.dataset.estado = e;
  }
  function avisoTopo(texto, rot, fn) {
    const box = document.getElementById("toasts");
    if (!box) return;
    const el = document.createElement("div");
    el.className = "toast"; el.textContent = texto;
    if (rot) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "toast-acao"; b.textContent = rot;
      b.addEventListener("click", () => { el.remove(); fn(); });
      el.appendChild(b);
    } else setTimeout(() => el.remove(), 4000);
    box.appendChild(el);
  }

  // ------------------------------------------------------------------------ interface
  window.RadarConta = {
    alterou,
    renovar: () => renovar(true),
    get email() { return S?.user?.email || ""; },
    sair,
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { renovar().then((ok) => ok && conferirOutroAparelho()); }
    else enviar();
  });
  window.addEventListener("pagehide", () => { enviar(); });

  // -------------------------------------------------------------------------- início
  async function iniciar() {
    let volta = null;
    try { volta = await lerRetornoDoEmail(); } catch { volta = { erro: "Sem conexão com o servidor de acesso. Confira a internet e tente de novo." }; }
    if (volta?.erro) { limparSessao(); telaEntrada(volta.erro); return; }
    if (volta?.tipo === "recovery") { telaNovaSenha(); return; }
    if (!S?.refresh_token || !S?.user?.id) { limparSessao(); telaEntrada(); return; }
    document.documentElement.classList.add("acesso-bloqueado");
    if (await renovar()) { await abrir(); return; }
    if (S) {
      // Sem conexão com o Supabase, mas a sessão ainda é válida: abre normalmente.
      if (S.expires_at - agora() > 0) { gravarCookie(); agendarRenovacao(); document.documentElement.classList.remove("acesso-bloqueado"); carregarApp(); montarConta(); }
      else telaEntrada("Não foi possível confirmar o acesso. Confira a internet e entre novamente.");
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
