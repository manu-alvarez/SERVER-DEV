"""Generate the two single-file entrypoints used by the private VPS mounts."""
import argparse
import ast
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root = Path(__file__).resolve().parent
    calc = (root / "calculator.py").read_text()
    for name, imports in (
        ("provider_bridge.py", "NAME, SCHEMA, valid"),
        ("panel_runtime.py", "NAME, TOOLSET, SCHEMA, calculate"),
    ):
        marker = "from calculator import " + imports
        input_file = (root / name).read_text()
        if input_file.count(marker) != 1:
            raise ValueError(f"Could not identify the calculator import in {name}")
        code = input_file.replace(marker, calc)
        ast.parse(code)
        (args.output / name).write_text(code)


if __name__ == "__main__":
    main()
