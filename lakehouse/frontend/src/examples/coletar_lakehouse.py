"""Consulta a última leitura de uma tag analógica e de uma tag digital."""
import argparse
import getpass
import json
import os
from decimal import Decimal
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen


def coletar(base, chave, tag_id, tipo):
    query = urlencode({"tag_id": tag_id})
    request = Request(f"{base}/api/lakehouse/v1/latest?{query}")
    request.add_unredirected_header("Authorization", f"Bearer {chave}")
    with urlopen(request, timeout=10) as resposta:
        ponto = json.load(resposta)["data"]

    if ponto is None:
        print(f"{tag_id}: nenhuma leitura disponível no seu escopo.")
        return
    if ponto["tag_type"] != tipo:
        print(f"{tag_id}: tipo {ponto['tag_type']}; esperado {tipo}.")
        return

    valor = Decimal(ponto["value"])
    if tipo == "DIGITAL":
        leitura = f"estado {int(valor)}" if valor in (0, 1) else f"valor digital {valor}"
    else:
        unidade = ponto["engineering_unit"] or ""
        leitura = f"{valor:f} {unidade}".rstrip()
    print(f"{tag_id}: {leitura} | {ponto['event_time_utc']} | qualidade={ponto['quality_code']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("servidor", help="Origem da aplicação, como https://servidor")
    parser.add_argument("tag_analogica")
    parser.add_argument("tag_digital")
    args = parser.parse_args()

    base = args.servidor.rstrip("/")
    url = urlsplit(base)
    if url.path or url.query or url.fragment or url.username or url.password:
        parser.error("Informe somente a origem, sem caminho, usuário ou senha.")
    if not url.hostname or not (
        url.scheme == "https"
        or (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"})
    ):
        parser.error("Use HTTPS. HTTP é aceito somente em localhost.")

    chave = (os.getenv("LAKEHOUSE_API_TOKEN") or getpass.getpass("Chave Lakehouse: ")).strip()
    if not chave:
        parser.error("Informe uma chave de acesso.")

    try:
        coletar(base, chave, args.tag_analogica, "ANALOG")
        sleep(2)
        coletar(base, chave, args.tag_digital, "DIGITAL")
    except HTTPError as erro:
        if erro.code in (429, 503):
            espera = erro.headers.get("Retry-After")
            aviso = f" Aguarde {espera} s antes de tentar novamente." if espera else ""
            raise SystemExit(f"API temporariamente ocupada (HTTP {erro.code}).{aviso}")
        raise SystemExit(f"Consulta recusada (HTTP {erro.code}). Confira a chave e as permissões.")
    except (URLError, TimeoutError) as erro:
        raise SystemExit(f"Não foi possível consultar a API: {erro}")


if __name__ == "__main__":
    main()
