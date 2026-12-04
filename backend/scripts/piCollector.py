"""Launch the existing collector with the configured Python, without opening a browser."""
import argparse
import importlib.util
import site
import sys
from pathlib import Path

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--base", required=True)
args, collector_args = parser.parse_known_args()
base = Path(args.base).resolve()
# A copied virtualenv may reference another machine's interpreter. Reuse compatible
# installed packages with the selected interpreter when pythonnet is not global.
if importlib.util.find_spec("pythonnet") is None:
    local_packages = base / ".venv" / "Lib" / "site-packages"
    if local_packages.exists():
        site.addsitedir(str(local_packages))
sys.path.insert(0, str(base))
from monitor import main

sys.argv = [str(base / "monitor.py"), *collector_args]
main()
