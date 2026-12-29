#!/usr/bin/env python3
"""
Extração automatizada e auditável de relatórios SAP Fiori (CTG Brasil) com Playwright.

Segue o mesmo padrão operacional de `backend/scripts/piCollector.py`:
- Usa o Python já instalado na máquina (sem venv adicional).
- Utiliza perfil persistente do Chrome/Chromium fora do Git (`%LOCALAPPDATA%\\Engenharia\\sap-fiori-profile`).
- Nunca armazena senhas, nunca contorna SSO/MFA e nunca executa escrita no SAP.
- Aplica guardrail obrigatório de advertência de tamanho/memória e validação XLSX antes de promover o arquivo.

Uso:
  python backend/scripts/sapFioriDownload.py login
  python backend/scripts/sapFioriDownload.py download --dir "E:\\apps\\Engenharia\\Ajustes"
  python backend/scripts/sapFioriDownload.py download --report maintenance_orders --headed
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import os
import re
import sys
import time
import unicodedata
import uuid
import zipfile
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from openpyxl import load_workbook
from playwright.async_api import BrowserContext, Download, Locator, Page, async_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_IMPORT_DIR = REPO_ROOT / "Ajustes"
DEFAULT_LOGS_DIR = REPO_ROOT / "logs"
DEFAULT_MANIFESTS_DIR = DEFAULT_LOGS_DIR / "sap-fiori-manifests"


class ReportState(str, Enum):
    PENDING = "PENDING"
    NAVIGATING = "NAVIGATING"
    VIEW_VERIFIED = "VIEW_VERIFIED"
    QUERYING = "QUERYING"
    QUERY_READY = "QUERY_READY"
    EXPORT_MENU = "EXPORT_MENU"
    EXPORT_REQUESTED = "EXPORT_REQUESTED"
    SIZE_WARNING_CONFIRMED = "SIZE_WARNING_CONFIRMED"
    SERVER_FETCHING = "SERVER_FETCHING"
    FILE_GENERATING = "FILE_GENERATING"
    DOWNLOAD_STARTED = "DOWNLOAD_STARTED"
    DOWNLOADED = "DOWNLOADED"
    VALIDATING = "VALIDATING"
    VERIFIED = "VERIFIED"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class FailureCode(str, Enum):
    AUTH_REQUIRED = "AUTH_REQUIRED"
    VIEW_MISMATCH = "VIEW_MISMATCH"
    QUERY_TIMEOUT = "QUERY_TIMEOUT"
    UNEXPECTED_DIALOG = "UNEXPECTED_DIALOG"
    EMPTY_RESULT = "EMPTY_RESULT"
    EXPORT_TIMEOUT = "EXPORT_TIMEOUT"
    DOWNLOAD_FAILED = "DOWNLOAD_FAILED"
    INVALID_FILE = "INVALID_FILE"
    SCHEMA_MISMATCH = "SCHEMA_MISMATCH"
    CANCELLED = "CANCELLED"
    FAILED = "FAILED"


class SapWorkerError(RuntimeError):
    def __init__(self, code: FailureCode, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ReportSpec:
    report_key: str
    launchpad_link: str
    table_heading: str
    view_name: str
    output_filename: str
    required_headers: tuple[str, ...]


@dataclass
class ValidationResult:
    valid: bool
    sheet_name: str = ""
    sheet_names: list[str] = field(default_factory=list)
    headers: list[str] = field(default_factory=list)
    row_count: int = 0
    byte_size: int = 0
    sha256: str = ""
    error_code: FailureCode | None = None
    error_message: str = ""


@dataclass
class ReportRunResult:
    report_key: str
    output_filename: str
    state: ReportState = ReportState.PENDING
    source_count: int | None = None
    file_row_count: int | None = None
    suggested_filename: str | None = None
    final_path: Path | None = None
    byte_size: int = 0
    file_sha256: str = ""
    headers: list[str] = field(default_factory=list)
    export_warning_confirmed: bool = False
    warning_details: str | None = None
    elapsed_ms: int = 0
    error_code: FailureCode | None = None
    error_message: str | None = None
    count_mismatch: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "report_key": self.report_key,
            "output_filename": self.output_filename,
            "state": self.state.value,
            "source_count": self.source_count,
            "file_row_count": self.file_row_count,
            "suggested_filename": self.suggested_filename,
            "final_path": str(self.final_path) if self.final_path else None,
            "byte_size": self.byte_size,
            "file_sha256": self.file_sha256,
            "headers": self.headers,
            "export_warning_confirmed": self.export_warning_confirmed,
            "warning_details": self.warning_details,
            "elapsed_ms": self.elapsed_ms,
            "error_code": self.error_code.value if self.error_code else None,
            "error_message": self.error_message,
            "count_mismatch": self.count_mismatch,
        }


REPORT_SPECS: tuple[ReportSpec, ...] = (
    ReportSpec(
        report_key="maintenance_orders",
        launchpad_link="Procurar ordem de manutenção e operação",
        table_heading="Ordens de manutenção e operações",
        view_name="PERF_PPCM_ENG",
        output_filename="Ordens de manutenção e operações.xlsx",
        required_headers=(
            "Ordem",
            "Tipo de ordem",
            "Objeto técnico",
            "Centro de trabalho de manutenção",
            "Trabalho",
            "Data de criação",
            "Status sistema ordem",
        ),
    ),
    ReportSpec(
        report_key="maintenance_notifications",
        launchpad_link="Procurar nota de manutenção",
        table_heading="Notas PM",
        view_name="PERF_PPCM_ENG",
        output_filename="Notas PM.xlsx",
        required_headers=(
            "Nota",
            "Tipo de nota",
            "Objeto técnico",
            "Centro de trabalho principal",
            "Criado em",
            "Status do sistema",
            "Centro planejamento",
        ),
    ),
    ReportSpec(
        report_key="maintenance_confirmations",
        launchpad_link="Procurar confirmação de ordem de manutenção",
        table_heading="Confirmações de ordem de manutenção",
        view_name="PERF_PPCM_ENG",
        output_filename="Confirmações de ordem de manutenção.xlsx",
        required_headers=(
            "Ordem",
            "Centro de trabalho",
            "Trabalho real",
            "Unidade de trabalho real",
            "Confirmação do estorno",
            "Data de início da execução",
            "Data do fim da execução",
        ),
    ),
)
REPORTS_BY_KEY: dict[str, ReportSpec] = {spec.report_key: spec for spec in REPORT_SPECS}

AUTH_URL_HINTS = (
    "login.microsoftonline.com",
    "adfs",
    "saml2",
    "idp",
    "oauth2/authorize",
    "sap/public/bc/icf/logon",
)
SIZE_WARNING_KEYWORDS = (
    "advertência",
    "advertencia",
    "demasiado grande",
    "grande demais",
    "capacidade de memória",
    "capacidade de memoria",
    "linhas",
    "colunas",
    "too large",
    "memory",
)
MEMORY_HARD_ERROR_KEYWORDS = (
    "erro de memória",
    "erro de memoria",
    "out of memory",
    "tsv_tnew_page_alloc_failed",
    "dump",
    "internal server error",
    "500 internal",
)
PROGRESS_FETCH_KEYWORDS = ("chamando dados do servidor", "fetching data")
PROGRESS_FILE_KEYWORDS = ("gerando arquivo", "generating file")

logger = logging.getLogger("sap_fiori_download")


def _default_profile_dir() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "Engenharia" / "sap-fiori-profile"
    return Path.home() / ".engenharia" / "sap-fiori-profile"


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "sim", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return max(1, int(raw.strip()))
    except ValueError:
        return default


@dataclass(frozen=True)
class DownloadConfig:
    sap_url: str
    home_group_name: str
    output_dir: Path
    profile_dir: Path
    manifests_dir: Path
    browser_channel: str | None
    headless: bool
    nav_timeout_sec: int
    query_timeout_sec: int
    export_timeout_sec: int
    job_timeout_sec: int

    @classmethod
    def from_env(
        cls,
        *,
        output_dir: str | Path | None = None,
        headless: bool | None = None,
        browser_channel: str | None = None,
        profile_dir: str | Path | None = None,
    ) -> "DownloadConfig":
        raw_dir = output_dir or os.environ.get("SAP_MAINT_IMPORT_DIR") or DEFAULT_IMPORT_DIR
        raw_profile = profile_dir or os.environ.get("SAP_PROFILE_DIR") or _default_profile_dir()
        raw_channel = browser_channel if browser_channel is not None else os.environ.get("SAP_BROWSER_CHANNEL", "chrome")
        clean_channel = raw_channel.strip() if raw_channel and raw_channel.strip() else None

        return cls(
            sap_url=os.environ.get("SAP_FIORI_URL", "https://sap.ctgbr.com.br/sap/bc/ui2/flp?sap-language=PT#Shell-home").strip(),
            home_group_name=os.environ.get("SAP_HOME_GROUP", "Minha página inicial").strip(),
            output_dir=Path(raw_dir).resolve(),
            profile_dir=Path(raw_profile).resolve(),
            manifests_dir=DEFAULT_MANIFESTS_DIR.resolve(),
            browser_channel=clean_channel,
            headless=_env_bool("SAP_HEADLESS", True) if headless is None else headless,
            nav_timeout_sec=_env_int("SAP_NAV_TIMEOUT_SEC", 90),
            query_timeout_sec=_env_int("SAP_QUERY_TIMEOUT_SEC", 120),
            export_timeout_sec=_env_int("SAP_EXPORT_TIMEOUT_SEC", 1200),
            job_timeout_sec=_env_int("SAP_JOB_TIMEOUT_SEC", 3600),
        )


def normalize_header(value: str) -> str:
    text = unicodedata.normalize("NFD", str(value or ""))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", text).strip().lower()


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_heading_count(heading_text: str, expected_title: str) -> int | None:
    if not heading_text:
        return None
    text = heading_text.strip()
    if expected_title and expected_title.lower() not in text.lower():
        return None
    m = re.search(r"\(\s*([\d.,\s\u00a0]+)\s*\)\s*$", text)
    if not m:
        return None
    digits = re.sub(r"[^\d]", "", m.group(1))
    return int(digits) if digits else None


def is_size_warning_dialog(title: str, body: str) -> bool:
    combined = f"{title} {body}".lower()
    if any(err in combined for err in MEMORY_HARD_ERROR_KEYWORDS):
        return False
    has_export_context = "exportar" in combined or "export" in combined or "documento" in combined
    matched_keywords = sum(1 for kw in SIZE_WARNING_KEYWORDS if kw in combined)
    return has_export_context and matched_keywords >= 2


def extract_warning_dimensions(body: str) -> str | None:
    m = re.search(r"(\d[\d.,]*)\s*linhas?\s*e\s*(\d[\d.,]*)\s*colunas?", body, flags=re.IGNORECASE)
    return f"{m.group(1)} linhas x {m.group(2)} colunas" if m else None


def validate_xlsx_file(file_path: Path, spec: ReportSpec) -> ValidationResult:
    if not file_path.exists() or not file_path.is_file():
        return ValidationResult(valid=False, error_code=FailureCode.INVALID_FILE, error_message=f"Arquivo não encontrado: {file_path.name}")

    byte_size = file_path.stat().st_size
    if byte_size == 0:
        return ValidationResult(valid=False, byte_size=0, error_code=FailureCode.INVALID_FILE, error_message="Arquivo exportado está vazio (0 bytes).")

    with file_path.open("rb") as fh:
        magic = fh.read(32).lstrip()
    if magic.startswith((b"<html", b"<!DOCTYPE", b"<!doctype", b"<HTML", b"<?xml")):
        return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message="Conteúdo baixado é HTML/XML de erro, não um XLSX válido.")

    if not zipfile.is_zipfile(file_path):
        return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message="Arquivo não é um pacote ZIP OOXML válido.")

    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            if "xl/workbook.xml" not in set(zf.namelist()):
                return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message="Arquivo ZIP não contém xl/workbook.xml.")
            bad_member = zf.testzip()
            if bad_member is not None:
                return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message=f"Arquivo XLSX corrompido (membro: {bad_member}).")
    except zipfile.BadZipFile as exc:
        return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message=f"Arquivo ZIP corrompido: {exc}")

    wb = None
    fh = None
    try:
        fh = file_path.open("rb")
        wb = load_workbook(filename=fh, read_only=True, data_only=True)
        sheet_names = list(wb.sheetnames)
        if not sheet_names:
            return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message="Planilha não possui abas.")

        ws = wb[sheet_names[0]]
        headers: list[str] = []
        row_count = 0
        for idx, row in enumerate(ws.iter_rows(values_only=True)):
            if idx == 0:
                headers = [str(cell).strip() if cell is not None else "" for cell in row]
                continue
            if any(cell is not None and str(cell).strip() != "" for cell in row):
                row_count += 1

        if not any(headers):
            return ValidationResult(valid=False, sheet_name=sheet_names[0], sheet_names=sheet_names, byte_size=byte_size, error_code=FailureCode.SCHEMA_MISMATCH, error_message="Cabeçalho da planilha está vazio.")

        norm_found = {normalize_header(h) for h in headers if h}
        missing = [req for req in spec.required_headers if normalize_header(req) not in norm_found]
        if missing:
            return ValidationResult(
                valid=False,
                sheet_name=sheet_names[0],
                sheet_names=sheet_names,
                headers=headers,
                row_count=row_count,
                byte_size=byte_size,
                error_code=FailureCode.SCHEMA_MISMATCH,
                error_message=f"Colunas obrigatórias ausentes no Excel: {', '.join(missing)}",
            )

        return ValidationResult(
            valid=True,
            sheet_name=sheet_names[0],
            sheet_names=sheet_names,
            headers=headers,
            row_count=row_count,
            byte_size=byte_size,
            sha256=compute_sha256(file_path),
        )
    except Exception as exc:
        return ValidationResult(valid=False, byte_size=byte_size, error_code=FailureCode.INVALID_FILE, error_message=f"Falha ao abrir XLSX com openpyxl: {exc}")
    finally:
        if wb is not None:
            wb.close()
        if fh is not None:
            fh.close()


def atomic_promote(temp_path: Path, final_path: Path) -> None:
    final_path.parent.mkdir(parents=True, exist_ok=True)
    os.replace(temp_path, final_path)


@asynccontextmanager
async def open_persistent_context(
    config: DownloadConfig,
    *,
    headless_override: bool | None = None,
) -> AsyncIterator[tuple[BrowserContext, Page]]:
    config.profile_dir.mkdir(parents=True, exist_ok=True)
    config.output_dir.mkdir(parents=True, exist_ok=True)
    headless = config.headless if headless_override is None else headless_override

    async with async_playwright() as p:
        launch_kwargs: dict[str, Any] = {
            "user_data_dir": str(config.profile_dir),
            "headless": headless,
            "accept_downloads": True,
            "locale": "pt-BR",
            "viewport": {"width": 1440, "height": 900},
        }
        if config.browser_channel:
            launch_kwargs["channel"] = config.browser_channel

        logger.info("Iniciando navegador (channel=%s, headless=%s, profile=%s)", config.browser_channel or "chromium", headless, config.profile_dir)
        context = await p.chromium.launch_persistent_context(**launch_kwargs)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            page.set_default_timeout(config.nav_timeout_sec * 1000)
            yield context, page
        finally:
            await context.close()


async def is_auth_required(page: Page) -> bool:
    url = (page.url or "").lower()
    if any(hint in url for hint in AUTH_URL_HINTS):
        return True
    try:
        pw_input = page.locator("input[type='password']").first
        if await pw_input.count() > 0 and await pw_input.is_visible():
            return True
    except Exception:
        pass
    try:
        body_text = await page.locator("body").inner_text(timeout=1500)
        low = body_text.lower()
        if "sessão expirada" in low or "session timed out" in low or "efetuar logon" in low:
            return True
    except Exception:
        pass
    return False


async def _safe_inner_text(locator: Locator, timeout_ms: int = 1000) -> str:
    try:
        return (await locator.inner_text(timeout=timeout_ms)).strip()
    except Exception:
        return ""


async def run_interactive_login(config: DownloadConfig, *, timeout_sec: int = 300) -> None:
    logger.info("Abrindo navegador para bootstrap de login SAP Fiori (%s)...", config.sap_url)
    async with open_persistent_context(config, headless_override=False) as (_ctx, page):
        await page.goto(config.sap_url, wait_until="domcontentloaded", timeout=config.nav_timeout_sec * 1000)
        logger.info("Conclua o login corporativo (SSO/MFA) na janela aberta. Aguardando '%s' (até %ds)...", config.home_group_name, timeout_sec)

        deadline = asyncio.get_running_loop().time() + timeout_sec
        home_option = page.get_by_role("option", name=config.home_group_name, exact=True)
        home_btn = page.get_by_role("button", name="Página inicial", exact=True)

        while asyncio.get_running_loop().time() < deadline:
            try:
                if await home_option.is_visible() or await home_btn.is_visible():
                    logger.info("SAP Fiori Launchpad autenticado! Salvando sessão no perfil dedicado...")
                    await asyncio.sleep(2.0)
                    return
            except Exception:
                pass
            await asyncio.sleep(1.0)

        raise SapWorkerError(FailureCode.AUTH_REQUIRED, f"Tempo esgotado ({timeout_sec}s) aguardando login no SAP Fiori.")


async def navigate_to_launchpad_home(page: Page, config: DownloadConfig) -> None:
    await page.goto(config.sap_url, wait_until="domcontentloaded", timeout=config.nav_timeout_sec * 1000)

    home_option = page.get_by_role("option", name=config.home_group_name, exact=True)
    home_btn = page.get_by_role("button", name="Página inicial", exact=True)
    deadline = time.monotonic() + config.nav_timeout_sec
    auth_seen_since: float | None = None

    while time.monotonic() < deadline:
        try:
            if await home_option.count() > 0 and await home_option.first.is_visible():
                await home_option.first.click()
                await asyncio.sleep(1.5)
                return
            if await home_btn.count() > 0 and await home_btn.first.is_visible():
                # Já no Launchpad mesmo sem o option do grupo visível
                return
        except Exception:
            pass

        if await is_auth_required(page):
            # Permite até 15s de redirecionamento automático SSO/SAML antes de declarar AUTH_REQUIRED
            if auth_seen_since is None:
                auth_seen_since = time.monotonic()
            elif time.monotonic() - auth_seen_since >= 15.0:
                raise SapWorkerError(
                    FailureCode.AUTH_REQUIRED,
                    "Sessão SAP expirada ou login interativo necessário. Execute: npm run db:sync:sap:login",
                )
        else:
            auth_seen_since = None

        await asyncio.sleep(0.5)

    if await is_auth_required(page):
        raise SapWorkerError(FailureCode.AUTH_REQUIRED, "Sessão SAP expirada ou login necessário. Execute: npm run db:sync:sap:login")


async def ensure_table_view(page: Page, spec: ReportSpec) -> None:
    view_heading = page.get_by_role("heading", name=spec.view_name, exact=True)
    view_button = page.get_by_role("button", name=spec.view_name, exact=True)

    # Aguarda a SmartTable renderizar a visão padrão após o botão Iniciar ficar visível
    deadline = time.monotonic() + 15.0
    while time.monotonic() < deadline:
        try:
            if await view_heading.count() >= 1 and await view_heading.first.is_visible():
                return
            if await view_button.count() >= 1 and await view_button.first.is_visible():
                return
        except Exception:
            pass
        await asyncio.sleep(0.5)

    variant_triggers = page.locator("[id*='vm-trigger'], [aria-label*='Selecionar visão'], [aria-label*='Select View']")
    for idx in range(await variant_triggers.count()):
        trigger = variant_triggers.nth(idx)
        if not await trigger.is_visible():
            continue
        await trigger.click()
        await asyncio.sleep(0.4)
        candidate = page.get_by_role("listitem", name=spec.view_name, exact=True)
        if await candidate.count() == 0:
            candidate = page.get_by_role("option", name=spec.view_name, exact=True)
        if await candidate.count() == 1 and await candidate.is_visible():
            await candidate.click()
            await view_heading.first.wait_for(state="visible", timeout=15000)
            return
        await page.keyboard.press("Escape")

    raise SapWorkerError(FailureCode.VIEW_MISMATCH, f"Visão '{spec.view_name}' não encontrada no relatório '{spec.report_key}'.")


async def execute_query_and_wait_count(page: Page, spec: ReportSpec, config: DownloadConfig) -> int:
    start_btn = page.get_by_role("button", name="Iniciar", exact=True)
    await start_btn.wait_for(state="visible", timeout=config.nav_timeout_sec * 1000)
    await start_btn.click()

    deadline = time.monotonic() + config.query_timeout_sec
    export_btn = page.get_by_role("button", name="excel-attachment", exact=True)
    headings = page.get_by_role("heading")
    saw_busy = False
    last_count: int | None = None
    stable_ticks = 0

    await asyncio.sleep(0.8)

    while time.monotonic() < deadline:
        if await is_auth_required(page):
            raise SapWorkerError(FailureCode.AUTH_REQUIRED, "Sessão expirou durante a consulta.")

        busy = False
        try:
            busy_loc = page.locator(".sapUiLocalBusyIndicator, .sapUiBusy, [aria-busy='true']")
            for i in range(await busy_loc.count()):
                if await busy_loc.nth(i).is_visible():
                    busy = True
                    saw_busy = True
                    break
        except Exception:
            pass

        current_count: int | None = None
        try:
            for i in range(await headings.count()):
                text = await _safe_inner_text(headings.nth(i), timeout_ms=500)
                parsed = parse_heading_count(text, spec.table_heading)
                if parsed is not None:
                    current_count = parsed
                    break
        except Exception:
            pass

        export_enabled = False
        try:
            if await export_btn.count() == 1 and await export_btn.is_visible() and await export_btn.is_enabled():
                export_enabled = True
        except Exception:
            pass

        if not busy and current_count is not None:
            if current_count > 0 and export_enabled:
                stable_ticks = stable_ticks + 1 if current_count == last_count else 1
                last_count = current_count
                if stable_ticks >= 2:
                    return current_count
            elif current_count == 0 and (saw_busy or stable_ticks >= 6):
                stable_ticks = stable_ticks + 1 if current_count == last_count else 1
                last_count = 0
                if stable_ticks >= 8:
                    return 0

        await asyncio.sleep(0.5)

    raise SapWorkerError(FailureCode.QUERY_TIMEOUT, f"Timeout ({config.query_timeout_sec}s) aguardando consulta '{spec.report_key}'.")


async def inspect_dialogs_and_progress(
    page: Page,
    result: ReportRunResult,
    *,
    warning_confirmed: bool,
) -> tuple[bool, ReportState | None]:
    if await is_auth_required(page):
        raise SapWorkerError(FailureCode.AUTH_REQUIRED, "Sessão expirou durante a exportação.")

    dialogs = page.locator("[role='alertdialog'], [role='dialog']")
    new_state: ReportState | None = None

    for idx in range(await dialogs.count()):
        dlg = dialogs.nth(idx)
        if not await dlg.is_visible():
            continue

        body_text = await _safe_inner_text(dlg, timeout_ms=1000)
        low = body_text.lower()
        if not low:
            continue

        if any(kw in low for kw in PROGRESS_FETCH_KEYWORDS):
            new_state = ReportState.SERVER_FETCHING
            continue
        if any(kw in low for kw in PROGRESS_FILE_KEYWORDS):
            new_state = ReportState.FILE_GENERATING
            continue
        if any(kw in low for kw in MEMORY_HARD_ERROR_KEYWORDS):
            raise SapWorkerError(FailureCode.UNEXPECTED_DIALOG, f"Erro de memória/servidor SAP: {body_text[:200]}")

        header_text = await _safe_inner_text(dlg.locator("header, [role='heading']").first, timeout_ms=500)
        if is_size_warning_dialog(header_text, body_text):
            if warning_confirmed:
                continue
            confirm_btn = dlg.get_by_role("button", name="Exportar", exact=True)
            if await confirm_btn.count() != 1 or not await confirm_btn.is_visible():
                raise SapWorkerError(FailureCode.UNEXPECTED_DIALOG, "Advertência de tamanho detectada, mas botão 'Exportar' no diálogo não encontrado.")
            dims = extract_warning_dimensions(body_text)
            logger.info("[%s] Advertência de tamanho (%s). Confirmando 'Exportar' no diálogo...", result.report_key, dims or "sem dimensões")
            await confirm_btn.click()
            result.export_warning_confirmed = True
            result.warning_details = dims
            return True, ReportState.SIZE_WARNING_CONFIRMED

        if (await dlg.get_attribute("role")) == "alertdialog":
            raise SapWorkerError(FailureCode.UNEXPECTED_DIALOG, f"Diálogo inesperado durante exportação: {body_text[:200]}")

    return warning_confirmed, new_state


async def _find_launchpad_link(page: Page, expected_name: str, timeout_ms: int) -> Locator:
    """Localiza o link do relatório no Launchpad tolerando soft hyphens (\xad) inseridos pelo SAP UI5."""
    exact_loc = page.get_by_role("link", name=expected_name, exact=True)
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    target_norm = re.sub(r"\s+", " ", expected_name.replace("\xad", "")).strip().lower()

    while time.monotonic() < deadline:
        if await exact_loc.count() == 1 and await exact_loc.is_visible():
            return exact_loc
        links = page.get_by_role("link")
        for i in range(await links.count()):
            loc = links.nth(i)
            try:
                if not await loc.is_visible():
                    continue
                txt = (await loc.inner_text(timeout=300)).replace("\xad", "")
                if re.sub(r"\s+", " ", txt).strip().lower() == target_norm:
                    return loc
            except Exception:
                continue
        await asyncio.sleep(0.5)

    raise SapWorkerError(
        FailureCode.FAILED,
        f"Link '{expected_name}' não encontrado no Launchpad dentro de {timeout_ms // 1000}s.",
    )


async def export_single_report(
    page: Page,
    spec: ReportSpec,
    config: DownloadConfig,
    *,
    cancel_check: Callable[[], bool] | None = None,
    skip_launchpad_navigation: bool = False,
) -> ReportRunResult:
    t0 = time.monotonic()
    result = ReportRunResult(report_key=spec.report_key, output_filename=spec.output_filename)
    temp_path = config.output_dir / f".{spec.output_filename}.part"
    final_path = config.output_dir / spec.output_filename

    try:
        result.state = ReportState.NAVIGATING
        if not skip_launchpad_navigation:
            await navigate_to_launchpad_home(page, config)
            link = await _find_launchpad_link(page, spec.launchpad_link, config.nav_timeout_sec * 1000)
            await link.click()

        start_btn = page.get_by_role("button", name="Iniciar", exact=True)
        await start_btn.wait_for(state="visible", timeout=config.nav_timeout_sec * 1000)

        await ensure_table_view(page, spec)
        result.state = ReportState.VIEW_VERIFIED

        result.state = ReportState.QUERYING
        source_count = await execute_query_and_wait_count(page, spec, config)
        result.source_count = source_count
        if source_count == 0:
            raise SapWorkerError(FailureCode.EMPTY_RESULT, f"Consulta '{spec.report_key}' retornou 0 registros.")
        result.state = ReportState.QUERY_READY
        logger.info("[%s] Consulta pronta: %d registros no SAP.", spec.report_key, source_count)

        loop = asyncio.get_running_loop()
        download_future: asyncio.Future[Download] = loop.create_future()

        def on_download(download: Download) -> None:
            if not download_future.done():
                download_future.set_result(download)

        page.on("download", on_download)
        warning_confirmed = False
        try:
            export_btn = page.get_by_role("button", name="excel-attachment", exact=True)
            await export_btn.wait_for(state="visible", timeout=30000)
            if not await export_btn.is_enabled():
                raise SapWorkerError(FailureCode.FAILED, "Botão 'excel-attachment' está desabilitado.")

            result.state = ReportState.EXPORT_MENU
            try:
                await export_btn.click(timeout=5000)
            except Exception:
                # SAP UI5 SplitButton: a seta (sapMSBArrow) sobrepõe o centro do sapMSBText
                await export_btn.click(force=True)

            menu_export = page.get_by_role("menuitem", name="Exportar", exact=True)
            try:
                await menu_export.wait_for(state="visible", timeout=3000)
                await menu_export.click()
            except Exception:
                logger.debug("[%s] Menu 'Exportar' não exibido; exportação direta acionada.", spec.report_key)

            result.state = ReportState.EXPORT_REQUESTED
            deadline = time.monotonic() + config.export_timeout_sec

            while not download_future.done():
                if cancel_check and cancel_check():
                    raise SapWorkerError(FailureCode.CANCELLED, "Execução cancelada.")
                if time.monotonic() > deadline:
                    raise SapWorkerError(FailureCode.EXPORT_TIMEOUT, f"Timeout ({config.export_timeout_sec}s) no download de '{spec.report_key}'.")
                warning_confirmed, observed = await inspect_dialogs_and_progress(page, result, warning_confirmed=warning_confirmed)
                if observed is not None:
                    result.state = observed
                await asyncio.sleep(0.5)

            download = await download_future
            result.state = ReportState.DOWNLOAD_STARTED
            result.suggested_filename = download.suggested_filename

            failure = await download.failure()
            if failure:
                raise SapWorkerError(FailureCode.DOWNLOAD_FAILED, f"Falha no download: {failure}")

            config.output_dir.mkdir(parents=True, exist_ok=True)
            if temp_path.exists():
                temp_path.unlink()
            await download.save_as(str(temp_path))
            result.state = ReportState.DOWNLOADED
        finally:
            page.remove_listener("download", on_download)

        result.state = ReportState.VALIDATING
        validation = validate_xlsx_file(temp_path, spec)
        if not validation.valid:
            temp_path.unlink(missing_ok=True)
            raise SapWorkerError(validation.error_code or FailureCode.INVALID_FILE, validation.error_message)
        if validation.row_count == 0:
            temp_path.unlink(missing_ok=True)
            raise SapWorkerError(FailureCode.EMPTY_RESULT, f"Arquivo '{spec.output_filename}' sem registros.")

        if source_count is not None and validation.row_count != source_count:
            result.count_mismatch = True
            logger.warning("[%s] Divergência de contagem: SAP=%d vs Excel=%d.", spec.report_key, source_count, validation.row_count)

        atomic_promote(temp_path, final_path)
        result.state = ReportState.COMPLETED
        result.final_path = final_path
        result.file_row_count = validation.row_count
        result.byte_size = validation.byte_size
        result.file_sha256 = validation.sha256
        result.headers = validation.headers
        logger.info("[%s] Validado e salvo: %d linhas, %.2f MB -> %s", spec.report_key, validation.row_count, validation.byte_size / (1024 * 1024), final_path.name)
        return result

    except SapWorkerError as err:
        result.state = ReportState.FAILED
        result.error_code = err.code
        result.error_message = err.message
        logger.error("[%s] Falha (%s): %s", spec.report_key, err.code.value, err.message)
        return result
    except Exception as exc:
        result.state = ReportState.FAILED
        result.error_code = FailureCode.FAILED
        result.error_message = str(exc)
        logger.exception("[%s] Erro inesperado: %s", spec.report_key, exc)
        return result
    finally:
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)
        result.elapsed_ms = int((time.monotonic() - t0) * 1000)


async def download_reports(config: DownloadConfig, *, report_keys: list[str] | None = None) -> dict[str, Any]:
    specs = [REPORTS_BY_KEY[k] for k in report_keys] if report_keys else list(REPORT_SPECS)
    run_id = uuid.uuid4().hex[:12]
    started_at = datetime.now(timezone.utc).isoformat()
    job_deadline = time.monotonic() + config.job_timeout_sec
    results: list[ReportRunResult] = []

    async with open_persistent_context(config) as (_ctx, page):
        for spec in specs:
            if time.monotonic() > job_deadline:
                results.append(ReportRunResult(report_key=spec.report_key, output_filename=spec.output_filename, state=ReportState.FAILED, error_code=FailureCode.EXPORT_TIMEOUT, error_message="Timeout global atingido."))
                break
            res = await export_single_report(page, spec, config, cancel_check=lambda: time.monotonic() > job_deadline)
            results.append(res)
            if res.error_code == FailureCode.AUTH_REQUIRED or page.is_closed():
                break

    ok_count = sum(1 for r in results if r.state == ReportState.COMPLETED)
    overall = "EXTRACTED" if ok_count == len(specs) else ("PARTIAL" if ok_count > 0 else "FAILED")
    finished_at = datetime.now(timezone.utc).isoformat()

    config.manifests_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = config.manifests_dir / f"{datetime.now(timezone.utc).strftime('%Y-%m-%d')}_{run_id}.json"
    summary = {
        "run_id": run_id,
        "started_at": started_at,
        "finished_at": finished_at,
        "overall_status": overall,
        "output_dir": str(config.output_dir),
        "manifest_path": str(manifest_path),
        "reports": [r.to_dict() for r in results],
    }
    manifest_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Extrator SAP Fiori (Playwright) da aplicação Engenharia.")
    parser.add_argument("--dir", dest="output_dir", default=None, help="Pasta destino dos XLSX (padrão: Ajustes).")
    parser.add_argument("--profile-dir", dest="profile_dir", default=None, help="Diretório do perfil persistente.")
    parser.add_argument("--channel", dest="browser_channel", default=None, help="Canal do navegador (chrome, msedge ou vazio).")

    sub = parser.add_subparsers(dest="command", required=True)
    login_cmd = sub.add_parser("login", help="Abre navegador visível para login SSO/MFA no SAP Fiori.")
    login_cmd.add_argument("--timeout", type=int, default=300)

    dl_cmd = sub.add_parser("download", help="Baixa e valida os relatórios do SAP Fiori.")
    dl_cmd.add_argument("--report", choices=list(REPORTS_BY_KEY.keys()), default=None)
    dl_cmd.add_argument("--headed", action="store_true")
    dl_cmd.add_argument("--headless", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    args = build_parser().parse_args(argv)
    headless = False if getattr(args, "headed", False) else (True if getattr(args, "headless", False) else None)
    config = DownloadConfig.from_env(
        output_dir=args.output_dir,
        headless=headless,
        browser_channel=args.browser_channel,
        profile_dir=args.profile_dir,
    )

    try:
        if args.command == "login":
            asyncio.run(run_interactive_login(config, timeout_sec=args.timeout))
            return 0
        if args.command == "download":
            keys = [args.report] if args.report else None
            summary = asyncio.run(download_reports(config, report_keys=keys))
            print(f"SAP_DOWNLOAD_SUMMARY={json.dumps(summary, ensure_ascii=False)}")
            return 0 if summary["overall_status"] == "EXTRACTED" else 1
        return 2
    except SapWorkerError as err:
        logger.error("Falha (%s): %s", err.code.value, err.message)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
