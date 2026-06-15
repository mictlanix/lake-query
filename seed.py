"""Create a small Delta Lake table in ./data/example for testing."""
import sys
try:
    import deltalake as dl
    import pandas as pd
    import pyarrow as pa
except ImportError:
    print("Install seed deps first: pip install deltalake pandas pyarrow")
    sys.exit(1)

import random, string
from datetime import date, timedelta
from pathlib import Path

random.seed(42)

def rand_date(start=date(2023, 1, 1), n=730):
    return start + timedelta(days=random.randint(0, n))

def rand_str(k=6):
    return ''.join(random.choices(string.ascii_lowercase, k=k))

rows = 500
data = {
    "id":         list(range(1, rows + 1)),
    "user":       [rand_str() + "@example.com" for _ in range(rows)],
    "event":      [random.choice(["click", "view", "purchase", "signup", "logout"]) for _ in range(rows)],
    "amount":     [round(random.uniform(0, 500), 2) if random.random() > .3 else None for _ in range(rows)],
    "created_at": [rand_date().isoformat() for _ in range(rows)],
    "active":     [random.choice([True, False]) for _ in range(rows)],
}

path = str(Path(__file__).parent / "data" / "example")
table = pa.Table.from_pydict(data)
dl.write_deltalake(path, table, mode="overwrite")
print(f"Wrote {rows} rows → {path}")
