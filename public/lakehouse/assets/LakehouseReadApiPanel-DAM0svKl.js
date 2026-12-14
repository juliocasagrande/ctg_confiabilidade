import{j as e}from"./index-BCO-wZKy.js";import{r as t,ah as w,_ as P,ai as R,aj as y,G as I,ak as E}from"./icons-vendor-CO_22sCZ.js";import"./react-vendor-D5GNdP-v.js";import"./charts-vendor-D-U6rkyJ.js";const T=`"""Consulta a última leitura de uma tag analógica e de uma tag digital."""\r
import argparse\r
import getpass\r
import json\r
import os\r
from decimal import Decimal\r
from time import sleep\r
from urllib.error import HTTPError, URLError\r
from urllib.parse import urlencode, urlsplit\r
from urllib.request import Request, urlopen\r
\r
\r
def coletar(base, chave, tag_id, tipo):\r
    query = urlencode({"tag_id": tag_id})\r
    request = Request(f"{base}/api/lakehouse/v1/latest?{query}")\r
    request.add_unredirected_header("Authorization", f"Bearer {chave}")\r
    with urlopen(request, timeout=10) as resposta:\r
        ponto = json.load(resposta)["data"]\r
\r
    if ponto is None:\r
        print(f"{tag_id}: nenhuma leitura disponível no seu escopo.")\r
        return\r
    if ponto["tag_type"] != tipo:\r
        print(f"{tag_id}: tipo {ponto['tag_type']}; esperado {tipo}.")\r
        return\r
\r
    valor = Decimal(ponto["value"])\r
    if tipo == "DIGITAL":\r
        leitura = f"estado {int(valor)}" if valor in (0, 1) else f"valor digital {valor}"\r
    else:\r
        unidade = ponto["engineering_unit"] or ""\r
        leitura = f"{valor:f} {unidade}".rstrip()\r
    print(f"{tag_id}: {leitura} | {ponto['event_time_utc']} | qualidade={ponto['quality_code']}")\r
\r
\r
def main():\r
    parser = argparse.ArgumentParser(description=__doc__)\r
    parser.add_argument("servidor", help="Origem da aplicação, como https://servidor")\r
    parser.add_argument("tag_analogica")\r
    parser.add_argument("tag_digital")\r
    args = parser.parse_args()\r
\r
    base = args.servidor.rstrip("/")\r
    url = urlsplit(base)\r
    if url.path or url.query or url.fragment or url.username or url.password:\r
        parser.error("Informe somente a origem, sem caminho, usuário ou senha.")\r
    if not url.hostname or not (\r
        url.scheme == "https"\r
        or (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"})\r
    ):\r
        parser.error("Use HTTPS. HTTP é aceito somente em localhost.")\r
\r
    chave = (os.getenv("LAKEHOUSE_API_TOKEN") or getpass.getpass("Chave Lakehouse: ")).strip()\r
    if not chave:\r
        parser.error("Informe uma chave de acesso.")\r
\r
    try:\r
        coletar(base, chave, args.tag_analogica, "ANALOG")\r
        sleep(2)\r
        coletar(base, chave, args.tag_digital, "DIGITAL")\r
    except HTTPError as erro:\r
        if erro.code in (429, 503):\r
            espera = erro.headers.get("Retry-After")\r
            aviso = f" Aguarde {espera} s antes de tentar novamente." if espera else ""\r
            raise SystemExit(f"API temporariamente ocupada (HTTP {erro.code}).{aviso}")\r
        raise SystemExit(f"Consulta recusada (HTTP {erro.code}). Confira a chave e as permissões.")\r
    except (URLError, TimeoutError) as erro:\r
        raise SystemExit(f"Não foi possível consultar a API: {erro}")\r
\r
\r
if __name__ == "__main__":\r
    main()\r
`,G="/api/lakehouse/access-token",A="/api/lakehouse/v1",q=[["per_user_per_minute","Por usuário",30,"consultas/min"],["per_ip_per_minute","Por IP",90,"tentativas/min"],["total_reads_per_minute","Por instância",120,"consultas/min"],["total_attempts_per_minute","Entrada da instância",300,"tentativas/min"],["concurrent_requests","Por instância",2,"simultâneas"]];async function O(r,m){const a=await fetch(G,{method:r,signal:m,credentials:"same-origin",cache:"no-store",headers:r==="GET"?void 0:{"Content-Type":"application/json"}}),c=await a.json().catch(()=>({}));if(!a.ok){if(a.status===404)throw new Error("O serviço de chaves ainda não está disponível nesta instância.");if(a.status===401)throw new Error("A sessão expirou. Entre novamente para gerar uma chave.");if(a.status===429||a.status===503){const l=a.headers.get("Retry-After");if(l)throw new Error("Serviço temporariamente ocupado. Aguarde "+l+" s e tente novamente.")}throw new Error(c.error||"Não foi possível acessar o serviço de chaves.")}return c}function z(){const[r,m]=t.useState(null),[a,c]=t.useState(""),[l,j]=t.useState(!0),[b,p]=t.useState(""),[g,N]=t.useState(""),[C,_]=t.useState(""),u=t.useRef(null),v=t.useRef(null),d=t.useCallback(async i=>{u.current?.abort();const o=new AbortController;u.current=o,j(!0),N(""),p("");try{const s=await O(i,o.signal);if(o.signal.aborted)return;i==="GET"?(m(s),s.active||c("")):(m(f=>({...f,active:!!s.token,expires_at:s.expires_at})),c(s.token||""),p(i==="POST"?"Chave gerada. Copie antes de sair da página.":"Chave revogada."))}catch(s){o.signal.aborted||N(s instanceof Error?s.message:"Falha de comunicação com o servidor.")}finally{o.signal.aborted||j(!1)}},[]);t.useEffect(()=>{d("GET");const i=()=>{u.current?.abort(),c("")},o=s=>{s.persisted&&d("GET")};return window.addEventListener("pagehide",i),window.addEventListener("pageshow",o),()=>{u.current?.abort(),window.removeEventListener("pagehide",i),window.removeEventListener("pageshow",o)}},[d]),t.useEffect(()=>{a&&v.current?.focus()},[a]);const k=async()=>{try{await navigator.clipboard.writeText(a),p("Chave copiada.")}catch{v.current?.select(),p("Chave selecionada. Use Ctrl+C para copiar.")}},L=async()=>{try{await navigator.clipboard.writeText(T),_("Script copiado.")}catch{_("Selecione o script no quadro abaixo para copiá-lo.")}},S=r?.expires_at&&new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short"}).format(new Date(r.expires_at)),h="rounded-xl border border-slate-200 bg-white p-5 shadow-sm",x="flex items-center gap-2 text-base font-semibold text-slate-900",n="text-sm leading-relaxed text-slate-600";return e.jsxs("div",{className:"space-y-5",children:[e.jsx("p",{className:n,children:"Consulte usinas, pontos e a última leitura disponível em JSON. A chave respeita a permissão Lakehouse & Dados e o seu acesso por usina."}),e.jsxs("div",{className:"grid gap-5 2xl:grid-cols-2",children:[e.jsxs("section",{className:h,"aria-labelledby":"api-key-title",children:[e.jsxs("h2",{id:"api-key-title",className:x,children:[e.jsx(w,{className:"h-4 w-4"})," Chave de acesso"]}),e.jsx("p",{className:"mt-2 "+n,children:"A chave vale por até 8 horas e expira com a sessão que a gerou. Uma nova chave substitui a anterior."}),e.jsxs("div",{className:"mt-4 flex flex-wrap gap-2",children:[e.jsxs("button",{type:"button",className:"ctg-header-btn is-active",onClick:()=>void d("POST"),disabled:l||!r,children:[e.jsx(w,{className:"h-3.5 w-3.5"})," ",r?.active?"Gerar nova chave":"Gerar chave"]}),e.jsxs("button",{type:"button",className:"ctg-header-btn",onClick:()=>void d("DELETE"),disabled:l||!r?.active,children:[e.jsx(P,{className:"h-3.5 w-3.5"})," Revogar chave"]}),g&&e.jsxs("button",{type:"button",className:"ctg-header-btn",onClick:()=>void d("GET"),disabled:l,children:[e.jsx(R,{className:"h-3.5 w-3.5"})," Verificar novamente"]})]}),e.jsxs("div",{className:"mt-3 text-sm text-slate-600",role:"status",children:[l?"Aguarde…":r?.active?"Chave ativa até "+S+".":r?"Nenhuma chave ativa.":"",b&&e.jsx("p",{className:"mt-1",children:b})]}),g&&e.jsx("p",{className:"mt-2 text-sm",role:"alert",children:g}),a&&e.jsxs("div",{className:"mt-4",children:[e.jsx("label",{htmlFor:"generated-api-token",className:"block text-sm font-semibold",children:"Chave gerada"}),e.jsxs("div",{className:"mt-1 flex flex-wrap gap-2",children:[e.jsx("input",{id:"generated-api-token",ref:v,readOnly:!0,autoComplete:"off",spellCheck:!1,value:a,className:"min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm"}),e.jsxs("button",{type:"button",className:"ctg-header-btn",onClick:()=>void k(),children:[e.jsx(y,{className:"h-3.5 w-3.5"})," Copiar"]})]})]}),e.jsx("p",{className:"mt-3 "+n,children:"A chave aparece uma vez. Use HTTPS e mantenha a chave fora de URLs, código-fonte e logs."})]}),e.jsxs("section",{className:h,"aria-labelledby":"api-limits-title",children:[e.jsxs("h2",{id:"api-limits-title",className:x,children:[e.jsx(I,{className:"h-4 w-4"})," Limites de uso"]}),e.jsx("dl",{className:"mt-3 divide-y divide-slate-200 text-sm",children:q.map(([i,o,s,f])=>e.jsxs("div",{className:"flex justify-between gap-2 py-2",children:[e.jsx("dt",{className:"text-slate-600",children:o}),e.jsxs("dd",{className:"text-right font-semibold",children:[r?.limits?.[i]??s," ",f]})]},i))}),e.jsxs("p",{className:"mt-3 "+n,children:["Distribua as chamadas ao longo do minuto. Se receber ",e.jsx("code",{children:"429"})," ou ",e.jsx("code",{children:"503"}),", aguarde o número de segundos indicado em ",e.jsx("code",{children:"Retry-After"}),"."]})]})]}),e.jsxs("section",{className:h,"aria-labelledby":"api-routes-title",children:[e.jsxs("h2",{id:"api-routes-title",className:x,children:[e.jsx(E,{className:"h-4 w-4"})," Consultas disponíveis"]}),e.jsxs("p",{className:"mt-2 "+n,children:["Use ",e.jsx("code",{children:"Authorization: Bearer <chave>"}),". As consultas aceitam ",e.jsx("code",{children:"GET"})," e usam a base ",e.jsx("code",{children:A}),"."]}),e.jsx("div",{className:"mt-3 overflow-x-auto",children:e.jsxs("table",{className:"w-full text-left text-sm",children:[e.jsx("thead",{className:"border-b border-slate-200 text-slate-600",children:e.jsxs("tr",{children:[e.jsx("th",{scope:"col",className:"p-2",children:"Endpoint"}),e.jsx("th",{scope:"col",className:"p-2",children:"Resposta e parâmetros"})]})}),e.jsxs("tbody",{className:"divide-y divide-slate-200",children:[e.jsxs("tr",{children:[e.jsx("th",{scope:"row",className:"p-2 font-mono font-medium",children:"/plants"}),e.jsxs("td",{className:"p-2",children:["Usinas autorizadas. Aceita ",e.jsx("code",{children:"limit"})," e ",e.jsx("code",{children:"after"}),"."]})]}),e.jsxs("tr",{children:[e.jsx("th",{scope:"row",className:"p-2 font-mono font-medium",children:"/tags"}),e.jsxs("td",{className:"p-2",children:["Pontos habilitados. Aceita ",e.jsx("code",{children:"plant_id"}),", ",e.jsx("code",{children:"limit"})," e ",e.jsx("code",{children:"after"}),"."]})]}),e.jsxs("tr",{children:[e.jsx("th",{scope:"row",className:"p-2 font-mono font-medium",children:"/latest"}),e.jsxs("td",{className:"p-2",children:["Última leitura do ",e.jsx("code",{children:"tag_id"}),", com horário UTC e código de qualidade. ",e.jsx("code",{children:"data: null"})," indica leitura indisponível no seu escopo."]})]})]})]})}),e.jsxs("p",{className:"mt-3 "+n,children:["As listagens retornam 25 itens por padrão, até 100 por página. Use ",e.jsx("code",{children:"next_cursor"})," em ",e.jsx("code",{children:"after"}),", mantendo o filtro original. A cota individual é informada em ",e.jsx("code",{children:"RateLimit-Limit"}),", ",e.jsx("code",{children:"RateLimit-Remaining"})," e ",e.jsx("code",{children:"RateLimit-Reset"}),"."]}),e.jsx("pre",{className:"mt-3 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs",children:e.jsx("code",{children:'curl -H "Authorization: Bearer <chave>" "'+window.location.origin+A+'/tags?limit=25"'})})]}),e.jsxs("section",{className:h,"aria-labelledby":"api-example-title",children:[e.jsxs("div",{className:"flex flex-wrap items-center justify-between gap-2",children:[e.jsxs("h2",{id:"api-example-title",className:x,children:[e.jsx(E,{className:"h-4 w-4"})," Exemplo de coleta em Python"]}),e.jsxs("button",{type:"button",className:"ctg-header-btn",onClick:()=>void L(),children:[e.jsx(y,{className:"h-3.5 w-3.5"})," Copiar script"]})]}),e.jsxs("p",{className:"mt-2 "+n,children:["Gere uma chave e use ",e.jsx("code",{children:"/tags"})," para encontrar um ",e.jsx("code",{children:"tag_id"})," com tipo ",e.jsx("code",{children:"ANALOG"})," e outro com tipo ",e.jsx("code",{children:"DIGITAL"}),". Salve o script como"," ",e.jsx("code",{children:"coletar_lakehouse.py"})," e substitua os dois IDs no comando."]}),e.jsx("pre",{className:"mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs",children:e.jsx("code",{children:'python coletar_lakehouse.py "'+window.location.origin+'" TAG_ANALOGICA TAG_DIGITAL'})}),e.jsx("p",{className:"mt-3 "+n,children:"O script pede a chave sem exibi-la. Ele faz uma leitura por ponto, com dois segundos entre consultas, e mostra o valor analógico com a unidade, o estado digital (0 ou 1), o horário UTC e o código de qualidade. O significado dos estados digitais depende do ponto."}),e.jsx("p",{className:"mt-2 text-sm text-slate-600",role:"status",children:C}),e.jsx("pre",{className:"mt-3 max-h-[32rem] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed",children:e.jsx("code",{children:T})})]})]})}export{z as LakehouseReadApiPanel};
