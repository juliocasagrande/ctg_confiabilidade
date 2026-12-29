from __future__ import annotations

import base64
import importlib.util
from pathlib import Path

import pytest
from openpyxl import Workbook
from playwright.async_api import async_playwright

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "backend" / "scripts" / "sapFioriDownload.py"
spec = importlib.util.spec_from_file_location("sapFioriDownload", SCRIPT_PATH)
assert spec and spec.loader
sap_mod = importlib.util.module_from_spec(spec)
import sys
sys.modules["sapFioriDownload"] = sap_mod
spec.loader.exec_module(sap_mod)


def _create_valid_xlsx(path: Path, headers: list[str], rows: list[list[object]]) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "SAP Document Export"
    ws.append(headers)
    for r in rows:
        ws.append(r)
    wb.save(path)
    wb.close()


def test_parse_heading_count_and_size_warning_detection():
    assert sap_mod.parse_heading_count("Ordens de manutenção e operações (90.985)", "Ordens de manutenção e operações") == 90985
    assert sap_mod.parse_heading_count("Notas PM (45,781)", "Notas PM") == 45781
    assert sap_mod.parse_heading_count("Confirmações de ordem de manutenção (187.044)", "Confirmações de ordem de manutenção") == 187044
    assert sap_mod.parse_heading_count("Outro título (100)", "Notas PM") is None

    warning_body = (
        "Advertência: o documento exportado com 187044 linhas e 11 colunas é demasiado grande. "
        "A capacidade de memória da aplicação pode ter sido excedida."
    )
    assert sap_mod.is_size_warning_dialog("Exportar documento", warning_body) is True
    assert sap_mod.extract_warning_dimensions(warning_body) == "187044 linhas x 11 colunas"

    # Erro real de memória ou diálogo genérico não deve ser aceito
    assert sap_mod.is_size_warning_dialog("Erro", "Erro de memória TSV_TNEW_PAGE_ALLOC_FAILED ao exportar") is False
    assert sap_mod.is_size_warning_dialog("Confirmar exclusão", "Deseja apagar o registro?") is False


def test_validate_xlsx_file_accepts_valid_and_rejects_corrupt_html_or_missing_headers(tmp_path: Path):
    report_spec = sap_mod.REPORTS_BY_KEY["maintenance_notifications"]

    # 1. Válido
    valid_path = tmp_path / "Notas PM.xlsx"
    _create_valid_xlsx(
        valid_path,
        list(report_spec.required_headers),
        [["Nota 1 (10000001)", "Defeito (H1)", "Obj (OBJ1)", "CT (ELE1)", "12/28/2026", "MSEN", "ILS (1102)"]],
    )
    res_ok = sap_mod.validate_xlsx_file(valid_path, report_spec)
    assert res_ok.valid is True
    assert res_ok.row_count == 1
    assert len(res_ok.sha256) == 64

    # 2. HTML de erro disfarçado de .xlsx
    html_path = tmp_path / "erro.xlsx"
    html_path.write_text("<html><body>500 Internal Server Error</body></html>", encoding="utf-8")
    res_html = sap_mod.validate_xlsx_file(html_path, report_spec)
    assert res_html.valid is False
    assert res_html.error_code == sap_mod.FailureCode.INVALID_FILE

    # 3. Arquivo vazio
    empty_path = tmp_path / "vazio.xlsx"
    empty_path.write_bytes(b"")
    res_empty = sap_mod.validate_xlsx_file(empty_path, report_spec)
    assert res_empty.valid is False
    assert res_empty.error_code == sap_mod.FailureCode.INVALID_FILE

    # 4. Cabeçalho incompatível
    bad_schema = tmp_path / "schema.xlsx"
    _create_valid_xlsx(bad_schema, ["ColunaErrada"], [["valor"]])
    res_schema = sap_mod.validate_xlsx_file(bad_schema, report_spec)
    assert res_schema.valid is False
    assert res_schema.error_code == sap_mod.FailureCode.SCHEMA_MISMATCH


@pytest.mark.asyncio
async def test_export_guardrail_confirms_size_warning_once_and_validates_download(tmp_path: Path):
    """Simula página SAP Fiori com visão PERF_PPCM_ENG, advertência de tamanho e download XLSX."""
    report_spec = sap_mod.REPORTS_BY_KEY["maintenance_confirmations"]
    fixture_xlsx = tmp_path / "fixture.xlsx"
    _create_valid_xlsx(
        fixture_xlsx,
        list(report_spec.required_headers),
        [
            ["Ordem 1 (1000000001)", "Eletrica (ELE1)", "4.0 H", "H", "Não", "12/28/2026", "12/28/2026"],
            ["Ordem 2 (1000000002)", "Eletrica (ELE1)", "2.0 H", "H", "Não", "12/28/2026", "12/28/2026"],
        ],
    )
    b64_xlsx = base64.b64encode(fixture_xlsx.read_bytes()).decode("ascii")

    mock_html = f"""
    <!doctype html>
    <html lang="pt-BR">
    <body>
      <h2>Padrão</h2>
      <button id="btn-iniciar">Iniciar</button>
      <h3>PERF_PPCM_ENG</h3>
      <h2 id="tbl-heading">Confirmações de ordem de manutenção (0)</h2>
      <button id="btn-export" aria-label="excel-attachment" disabled>excel-attachment</button>
      <div id="menu" hidden>
        <div role="menuitem" id="menu-export">Exportar</div>
        <div role="menuitem">Exportar como...</div>
      </div>
      <div id="warn-dlg" role="alertdialog" hidden>
        <header>Exportar documento</header>
        <p>Advertência: o documento exportado com 187044 linhas e 11 colunas é demasiado grande.
           A capacidade de memória da aplicação pode ter sido excedida.</p>
        <button id="dlg-confirm">Exportar</button>
        <button id="dlg-cancel">Cancelar</button>
      </div>
      <script>
        const b64 = "{b64_xlsx}";
        document.getElementById('btn-iniciar').addEventListener('click', () => {{
          setTimeout(() => {{
            document.getElementById('tbl-heading').textContent = 'Confirmações de ordem de manutenção (2)';
            document.getElementById('btn-export').disabled = false;
          }}, 150);
        }});
        document.getElementById('btn-export').addEventListener('click', () => {{
          document.getElementById('menu').hidden = false;
        }});
        document.getElementById('menu-export').addEventListener('click', () => {{
          document.getElementById('menu').hidden = true;
          document.getElementById('warn-dlg').hidden = false;
        }});
        document.getElementById('dlg-confirm').addEventListener('click', () => {{
          document.getElementById('warn-dlg').hidden = true;
          const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const blob = new Blob([bytes], {{ type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }});
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'Confirmações de ordem de manutenção.xlsx';
          document.body.appendChild(a);
          a.click();
        }});
      </script>
    </body>
    </html>
    """

    out_dir = tmp_path / "Ajustes"
    cfg = sap_mod.DownloadConfig(
        sap_url="about:blank",
        home_group_name="Minha página inicial",
        output_dir=out_dir,
        profile_dir=tmp_path / "profile",
        manifests_dir=tmp_path / "manifests",
        browser_channel="chrome",
        headless=True,
        nav_timeout_sec=15,
        query_timeout_sec=15,
        export_timeout_sec=30,
        job_timeout_sec=60,
    )

    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", headless=True)
        context = await browser.new_context(accept_downloads=True)
        page = await context.new_page()
        await page.set_content(mock_html)

        result = await sap_mod.export_single_report(
            page,
            report_spec,
            cfg,
            skip_launchpad_navigation=True,
        )
        await context.close()
        await browser.close()

    assert result.state == sap_mod.ReportState.COMPLETED
    assert result.export_warning_confirmed is True
    assert result.warning_details == "187044 linhas x 11 colunas"
    assert result.source_count == 2
    assert result.file_row_count == 2
    assert result.count_mismatch is False
    assert (out_dir / report_spec.output_filename).exists()
