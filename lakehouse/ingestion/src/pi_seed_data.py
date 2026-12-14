import json
from pathlib import Path

_SEED = Path(__file__).resolve().parents[2] / "shared" / "pi_points_seed.json"


def read_pi_points_seed() -> list[list[str]]:
    with _SEED.open(encoding="utf-8") as seed:
        return json.load(seed)["points"]
