"""Try the receipt reader on some files, to judge how well it does.

    cd backend
    .venv/bin/python -m app.ai.try_receipt ~/receipts/*

It asks for the OpenRouter key if OPENROUTER_API_KEY is not set. Nothing is saved anywhere.
Each file is sent to the model and costs a little.
"""
import argparse
import getpass
import os
import sys
import time
from decimal import Decimal
from pathlib import Path

from openai import OpenAIError

from app.ai.receipts import ReadingError, read_receipt
from app.services.uploads import InvalidUpload


def show(fields: dict) -> None:
    for name in ("vendor_name", "expense_date", "amount", "category", "description", "notes"):
        print(f"  {name:13} {fields[name] if fields[name] is not None else '-'}")
    for line in fields["line_items"]:
        print(f"    {line['amount']:>10}  {line['category']:12} {line['description']}")
    if fields["line_items"] and fields["amount"]:
        added = sum(Decimal(line["amount"]) for line in fields["line_items"])
        verdict = "matches the total" if added == Decimal(fields["amount"]) else "DOES NOT MATCH the total"
        print(f"  lines add up to {added}: {verdict}")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Read receipts with the model and print what it found.")
    parser.add_argument("files", nargs="+", type=Path, help="JPEG, PNG or PDF")
    parser.add_argument("--vendors", type=Path, help="text file of known vendor names, one per line")
    parser.add_argument("--effort", choices=("none", "low", "high"), default="low",
                        help="how much the model reasons first (default: low)")
    args = parser.parse_args(argv)

    vendors = []
    if args.vendors:
        vendors = [line.strip() for line in args.vendors.read_text().splitlines() if line.strip()]
    if not os.environ.get("OPENROUTER_API_KEY"):
        os.environ["OPENROUTER_API_KEY"] = getpass.getpass("OpenRouter key (not shown): ").strip()

    read, spent = 0, 0.0
    for path in args.files:
        print(f"\n{path.name}")
        started = time.monotonic()
        try:
            reading = read_receipt(path.read_bytes(), vendors, effort=args.effort)
        except (OSError, InvalidUpload, ReadingError, OpenAIError) as error:
            print(f"  FAILED: {error}")
            continue
        show(reading.fields)
        cost = "cost not reported" if reading.cost is None else f"${reading.cost:.5f}"
        print(f"  ({time.monotonic() - started:.1f} s, {cost})")
        read += 1
        spent += reading.cost or 0

    print(f"\nRead {read} of {len(args.files)}. Reported cost of those: ${spent:.5f}")
    return 0 if read == len(args.files) else 1


if __name__ == "__main__":
    sys.exit(main())
