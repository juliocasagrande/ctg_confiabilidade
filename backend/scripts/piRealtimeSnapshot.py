"""Read the existing collector database in a subprocess, without connecting to PI."""
import argparse
import json
import sys
from pathlib import Path
parser = argparse.ArgumentParser()
parser.add_argument("--base", required=True)
args = parser.parse_args()
base = Path(args.base).resolve()
sys.path.insert(0, str(base))
from dashboard import snapshot
sys.stdout.reconfigure(encoding="utf-8")
print(json.dumps(snapshot(base), ensure_ascii=False, allow_nan=False))
