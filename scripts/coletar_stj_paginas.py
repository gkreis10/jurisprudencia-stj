"""Jurisprudência em Teses e ministros do STJ, coletados no computador do escritório.

Antes, estas duas coletas rodavam uma vez por semana pelo navegador (scripts/coletar-teses.js e
scripts/coletar-ministros.js). O portal do STJ responde normalmente a estas páginas quando o acesso
parte do computador do escritório, com o robô identificado; por isso elas passaram para a mesma
rotina das demais coletas. Mesmos arquivos de saída e mesmo formato:
  fontes/teses/AAAA-MM-DD.json                       (sempre: registra também a data da conferência)
  fontes/composicao/ministros-atualizacoes.json      (só quando a lista ou um currículo mudou)
Pausas entre as páginas, para não pesar no portal. Uso: python scripts/coletar_stj_paginas.py [--so teses|ministros]
Na rotina "Atualizar e publicar" roda com --intervalo 6: uma vez por semana, na primeira coleta depois de 6 dias.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path

from bs4 import BeautifulSoup, NavigableString, Tag

RAIZ = Path(__file__).resolve().parent.parent
TESES = RAIZ / "fontes" / "teses"
COMPOSICAO = RAIZ / "fontes" / "composicao"
UA = "RadarSTJ/1.0 (https://jurisprudencia-stj-gkreis10.pages.dev/)"
HOJE = date.today().isoformat()


def log(*a):
    print(*a, flush=True)


def ler(url: str, cod: str) -> BeautifulSoup:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "pt-BR,pt;q=0.9"})
    for tentativa in range(3):  # página lenta: espera e tenta de novo (no máximo 3 vezes)
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return BeautifulSoup(r.read().decode(cod, errors="replace"), "html.parser")
        except (TimeoutError, urllib.error.URLError) as e:
            if isinstance(e, urllib.error.HTTPError) or tentativa == 2:
                raise
            time.sleep(15)


def limpo(s) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def texto(el) -> str:
    return limpo(el.get_text()) if el is not None else ""


def iso(br: str) -> str:
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", br or "")
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else ""


def gravar(caminho: Path, dados) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    caminho.write_text(json.dumps(dados, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


# ------------------------------------------------------------------ Jurisprudência em Teses
def ultima_coleta() -> tuple[int, str]:
    arqs = sorted(TESES.glob("*.json"), key=lambda p: p.stem)
    if not arqs:
        raise RuntimeError("fontes/teses vazio: sem referência da última coleta")
    d = json.loads(arqs[-1].read_text(encoding="utf-8"))
    return int(d.get("recente") or 0), str(d.get("coletadoEm") or "")


def coletar_teses(conferir: bool = False) -> dict:
    ultima, desde = ultima_coleta()
    if conferir:  # recoleta a última edição guardada e compara, sem gravar nada
        ultima, desde = ultima - 1, "9999-12-31"
    base = "https://processo.stj.jus.br/SCON/jt/"
    home = ler(base + "jt.jsp", "iso-8859-1")
    nums = [int(texto(e)) for e in home.select(".numeroSumula") if texto(e).isdigit()]
    recente = max(nums, default=0)
    if not recente:
        raise RuntimeError("não encontrei a edição mais recente na página inicial")
    if recente < ultima:
        raise RuntimeError(f"edição mais recente ({recente}) menor que a já guardada ({ultima})")
    alvo = set(range(ultima + 1, recente + 1))
    for tr in home.find_all("tr"):
        t = tr.get_text(" ")
        m = re.search(r"EDI[ÇC][ÃA]O N\.\s*(\d+)", t, re.I)
        d = iso(t)
        if m and d and (not desde or d > desde):
            alvo.add(int(m.group(1)))
    edicoes, ramos = {}, {}
    for n in sorted(alvo):
        time.sleep(1.5)  # pausa entre páginas
        doc = ler(base + "doc.jsp?livre=" + urllib.parse.quote(f"'{n}' INPATH(TIT)"), "iso-8859-1")
        bloco = doc.select_one(".gridEdicaoJT")
        if bloco is None:
            continue
        datas = [texto(e) for e in bloco.select(".clsData")]
        m = re.search(r'clsMateriaJT">([^<]+)<', str(doc))
        ramo = limpo(m.group(1)) if m else ""
        teses = []
        for t in doc.select(".clsTemasJT.redacaoAtual"):
            mm = re.match(r"^(\d+)\)\s*(.*)$", texto(t.select_one(".clsSubmitPesquisaTema")))
            if not mm:
                continue
            enun = mm.group(2)
            ref = " ".join(texto(c) for c in t.find_all("div", recursive=False)
                           if not c.get("class") and c.find("i", recursive=False) is not None)
            if ref:
                enun = f"{enun} {ref}"
            grupos = {}
            for h4 in t.find_all("h4"):
                prox = h4.find_next_sibling()
                lista = prox if isinstance(prox, Tag) and "clsJulgadosJT" in (prox.get("class") or []) else None
                grupos[texto(h4)] = [x for x in (texto(c) for c in lista.find_all(recursive=False)) if x] if lista else []
            ac = grupos.get("Acórdãos", [])
            dm = grupos.get("Decisões Monocráticas", [])
            sm = "".join(texto(s) for s in t.select(".saibaMais"))
            teses.append({"n": int(mm.group(1)), "t": enun, "ac": ac, "nac": len(ac), "dm": len(dm), "sm": sm})
        if not teses:
            continue
        edicoes[str(n)] = {"ed": str(n), "tit": texto(bloco.select_one(".clsVerbete")), "ate": datas[0] if datas else "",
                           "disp": datas[1] if len(datas) > 1 else "", "teses": teses}
        if ramo:
            ramos.setdefault(ramo, []).append(str(n))
    for e in edicoes.values():
        if not e["tit"] or not e["disp"] or not e["teses"]:
            raise RuntimeError(f"edição {e['ed']} incompleta; nada foi gravado")
    res = {"fonte": "STJ — Jurisprudência em Teses (processo.stj.jus.br/SCON/jt)", "coletadoEm": HOJE,
           "recente": recente, "edicoes": edicoes, "ramos": ramos}
    if conferir:
        guard = json.loads((RAIZ / "fontes" / "jurisprudencia-em-teses.json").read_text(encoding="utf-8")).get("edicoes", {})
        for arq in sorted(TESES.glob("*.json"), key=lambda p: p.stem):
            guard.update(json.loads(arq.read_text(encoding="utf-8")).get("edicoes", {}))
        for k, e in edicoes.items():
            g = guard.get(k)
            if not g:
                log(f"Conferência das Teses: edição {k} não está no arquivo principal")
                continue
            iguais = sum(1 for a, b in zip(e["teses"], g.get("teses", [])) if a == b)
            log(f"Conferência das Teses, edição {k}: título {'igual' if e['tit'] == g.get('tit') else 'DIFERENTE'}; "
                f"{iguais} de {len(e['teses'])} teses idênticas às guardadas ({len(g.get('teses', []))} guardadas)")
            for a, b in zip(e["teses"], g.get("teses", [])):
                if a != b:
                    log("  diferença na tese", a.get("n"), {c: (a.get(c), b.get(c)) for c in a if a.get(c) != b.get(c)})
                    break
        return res
    nome = TESES / f"{HOJE}.json"
    if nome.exists():
        nome = TESES / f"{HOJE}-2.json"
    gravar(nome, res)
    log(f"Teses: edição mais recente {recente}; {len(edicoes)} edição(ões) coletada(s): "
        + (", ".join(f"{k} ({len(v['teses'])} teses)" for k, v in edicoes.items()) or "nenhuma nova"))
    return res


# ------------------------------------------------------------------ Ministros e currículos
SECOES = ["Formação Acadêmica", "Funções Atuais", "Outras Atividades", "Principais Atividades Exercidas",
          "Atividade Docente", "Magistério", "Condecorações, títulos, medalhas", "Publicações"]
BLOCO = {"address", "article", "aside", "blockquote", "dd", "div", "dl", "dt", "fieldset", "figcaption", "figure",
         "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
         "section", "table", "tr", "ul", "tbody", "thead", "center"}


def texto_linhas(el: Tag) -> str:
    """Aproxima o innerText do navegador: blocos e <br> viram quebras de linha."""
    partes: list[str] = []

    def walk(n):
        if isinstance(n, NavigableString):
            if n.__class__.__name__ in ("Comment", "Script", "Stylesheet"):
                return
            partes.append(re.sub(r"\s+", " ", str(n)))
            return
        if not isinstance(n, Tag) or n.name in ("script", "style", "noscript"):
            return
        estilo = (n.get("style") or "").replace(" ", "").lower()
        if "display:none" in estilo or n.has_attr("hidden"):
            return
        if n.name == "br":
            partes.append("\n")
            return
        bloco = n.name in BLOCO
        if bloco:
            partes.append("\n\n" if n.name == "p" else "\n")
        for c in n.children:
            walk(c)
        if bloco:
            partes.append("\n\n" if n.name == "p" else "\n")
        elif n.name in ("td", "th"):
            partes.append("\t")

    walk(el)
    t = "".join(partes)
    linhas = [l.strip(" \t") for l in t.split("\n")]
    t = "\n".join(linhas)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def limpar_curriculo(t: str) -> str:
    L = t.split("\n")
    i = next((k for k, l in enumerate(L) if l.strip() == "Dados Pessoais"), -1)
    if i < 0:
        return t
    j = next((k for k in range(i + 1, len(L)) if L[k].strip() in SECOES), len(L))
    nasc = None
    for l in L[i:j]:
        m = re.match(r"^(?:Data de )?Nascimento\s*:\s*(.+)", l.strip(), re.I)
        if m:
            nasc = m.group(1).strip()
            break
    return "\n".join(L[:i] + (["", f"Nascimento: {nasc}"] if nasc else []) + [""] + L[j:]).strip()


def digital(t: str) -> str:
    return hashlib.sha256(re.sub(r"\s+", "", str(t or "")).encode("utf-8")).hexdigest()[:16]


def coletar_ministros(conferir: bool = False) -> dict:
    base = json.loads((COMPOSICAO / "stj-composicao.json").read_text(encoding="utf-8"))
    arq_atu = COMPOSICAO / "ministros-atualizacoes.json"
    ant = json.loads(arq_atu.read_text(encoding="utf-8")) if arq_atu.exists() else {"ministros": None, "curriculos": {}}
    lista_ant = [{"cod": m["cod"], "nome": m["nome"], "uf": m.get("uf", "")} for m in (ant.get("ministros") or base.get("ministros") or [])]
    ref_base = {c: digital(t) for c, t in (base.get("curriculos") or {}).items()}
    ref_ant = {c: digital(t) for c, t in (ant.get("curriculos") or {}).items()}

    site = "https://www.stj.jus.br"
    doc = ler(site + "/web/verMinistrosSTJ?parametro=2", "windows-1252")
    ministros, vistos = [], set()
    for linha in doc.select(".clsMinistrosLinha"):
        a = next((x for x in linha.select('a[href*="cod_matriculamin"]') if texto(x)), None)
        m = re.search(r"cod_matriculamin=(\d+)", a.get("href", "")) if a else None
        if not a or not m or m.group(1) in vistos:
            continue
        cod = m.group(1)
        vistos.add(cod)
        ministros.append({"ordem": len(ministros) + 1, "nome": texto(a), "cod": cod,
                          "uf": texto(linha.select_one(".clsMinistrosNaturalidade"))})
    if len(ministros) < 25:
        raise RuntimeError(f"lista de ministros incompleta ({len(ministros)}); nada foi alterado")

    dif_base, novos, falhas = {}, {}, []
    for m in ministros:
        time.sleep(1.5)
        try:
            cv = ler(f"{site}/web/verCurriculoMinistro?parametro=1&cod_matriculamin={m['cod']}", "windows-1252")
            el = cv.select_one(f".curriculo{m['cod']}")
            if el is None:
                falhas.append(m["cod"])
                continue
            t = limpar_curriculo(texto_linhas(el))
            h = digital(t)
            if h != ref_base.get(m["cod"]):
                dif_base[m["cod"]] = t
            if h != (ref_ant.get(m["cod"]) or ref_base.get(m["cod"])):
                novos[m["cod"]] = t
        except Exception as e:  # noqa: BLE001
            log(f"  currículo {m['cod']}: {e}")
            falhas.append(m["cod"])
    if len(falhas) > 5:
        raise RuntimeError(f"falha em {len(falhas)} currículos; nada foi alterado")

    chave = lambda l: json.dumps([[m["cod"], m["nome"], m.get("uf", "")] for m in l], ensure_ascii=False)
    lista_mudou = chave(ministros) != chave(lista_ant)
    entraram = [m["nome"] for m in ministros if not any(x["cod"] == m["cod"] for x in lista_ant)]
    sairam = [x["nome"] for x in lista_ant if not any(m["cod"] == x["cod"] for m in ministros)]
    mudou = lista_mudou or bool(novos)
    if conferir:
        log(f"Conferência dos ministros: {len(ministros)} na lista (lista {'mudou' if lista_mudou else 'igual'}); "
            f"{len(ministros) - len(novos) - len(falhas)} currículos com a mesma impressão digital da guardada, "
            f"{len(novos)} diferentes, {len(falhas)} falhas")
        for c, t in list(novos.items())[:1]:
            log("  exemplo de currículo diferente:", c, repr(t[:300]))
        return {"mudou": mudou}
    if mudou:
        gravar(arq_atu, {"fonte": "STJ — Ministros em atividade e currículos (www.stj.jus.br/web/verMinistrosSTJ)",
                         "coletadoEm": HOJE, "ministros": ministros, "curriculos": dif_base})
    nomes = {m["cod"]: m["nome"] for m in ministros}
    log(f"Ministros: {len(ministros)} em atividade; "
        + ("sem mudanças" if not mudou else
           f"entraram: {', '.join(entraram) or 'ninguém'}; saíram: {', '.join(sairam) or 'ninguém'}; "
           f"currículos atualizados: {', '.join(nomes.get(c, c) for c in novos) or 'nenhum'}")
        + (f"; falhas: {', '.join(falhas)}" if falhas else ""))
    return {"mudou": mudou}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--so", choices=["teses", "ministros"])
    ap.add_argument("--conferir", action="store_true", help="só compara com o que está guardado; não grava")
    ap.add_argument("--intervalo", type=int, default=0,
                    help="só coleta se a última coleta das Teses tiver pelo menos N dias (rotina semanal)")
    a = ap.parse_args()
    if a.intervalo and not a.conferir:
        _, ultima = ultima_coleta()
        if ultima and (date.today() - date.fromisoformat(ultima)).days < a.intervalo:
            log(f"Teses e ministros: última coleta em {ultima}; a próxima será feita a partir de {a.intervalo} dias.")
            return 0
    erros = 0
    for nome, fn in (("teses", coletar_teses), ("ministros", coletar_ministros)):
        if a.so and a.so != nome:
            continue
        try:
            fn(a.conferir)
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError) as e:
            log(f"{nome}: NÃO COLETADO ({e})")
            erros += 1
    return 1 if erros else 0


if __name__ == "__main__":
    sys.exit(main())
