#!/usr/bin/env python3
"""Try out Wave before building on it. Run by hand; nothing else uses it.

    python3 backend/scripts/wave_trial.py

It lists your Wave businesses (read only). If you pick one and type its name, it then adds a
small split expense to it, to see how Wave records it. Pick a TEST business: Wave's API
cannot delete what is added.

It asks for a full access token without showing it, sends it only to Wave, and saves nothing.
Standard library only.
"""
import datetime
import getpass
import json
import urllib.error
import urllib.request
import uuid

URL = "https://gql.waveapps.com/graphql/public"
PAYING_SUBTYPES = (
    "CASH_AND_BANK", "CREDIT_CARD", "LOANS",
    "DUE_TO_YOU_AND_OTHER_OWNERS", "NON_RETAINED_EARNINGS",
)

BUSINESSES = """query($page: Int!) {
  businesses(page: $page, pageSize: 50) {
    pageInfo { currentPage totalPages }
    edges { node { id name isClassicAccounting isArchived currency { code } } }
  }
}"""

ACCOUNTS = """query($businessId: ID!, $page: Int!) {
  business(id: $businessId) {
    accounts(page: $page, pageSize: 50, isArchived: false) {
      pageInfo { currentPage totalPages }
      edges { node { id name type { value } subtype { value } } }
    }
  }
}"""

CREATE = """mutation($input: MoneyTransactionCreateInput!) {
  moneyTransactionCreate(input: $input) {
    didSucceed
    inputErrors { path message code }
    transaction { id }
  }
}"""


class WaveError(Exception):
    pass


class NoRedirects(urllib.request.HTTPRedirectHandler):
    """A followed redirect would carry the token to wherever it points."""

    def redirect_request(self, *args, **kwargs):
        return None


def call(token, query, variables):
    """The response body, which may hold "errors". WaveError if there is none to read."""
    request = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "flock-tracker",
        },
    )
    try:
        with urllib.request.build_opener(NoRedirects).open(request, timeout=30) as response:
            text = response.read()
    except urllib.error.HTTPError as error:
        text = error.read()
        try:
            return json.loads(text)
        except ValueError:
            raise WaveError(f"Wave answered HTTP {error.code}")
    except (OSError, ValueError) as error:  # ValueError: a token with a line break in it
        reason = getattr(error, "reason", error)
        raise WaveError(f"No answer from Wave ({type(reason).__name__})")
    try:
        return json.loads(text)
    except ValueError:
        raise WaveError("Wave's answer could not be read")


def read(token, query, variables):
    """A query's data. Any error ends the run."""
    body = call(token, query, variables)
    if body.get("errors") or not body.get("data"):
        messages = "; ".join(e.get("message", "?") for e in body.get("errors", []))
        raise WaveError(messages or "Wave sent no data")
    return body["data"]


def pages(token, query, variables, find):
    nodes, page = [], 1
    while True:
        connection = find(read(token, query, {**variables, "page": page}))
        nodes += [edge["node"] for edge in connection["edges"]]
        if page >= (connection["pageInfo"]["totalPages"] or 1):
            return nodes
        page += 1


def choose(prompt, items, label):
    """One of the items, or None for Enter."""
    for number, item in enumerate(items, 1):
        print(f"  {number:2}. {label(item)}")
    while True:
        answer = input(f"{prompt} (number, or Enter to stop): ").strip()
        if not answer:
            return None
        if answer.isdigit() and 1 <= int(answer) <= len(items):
            return items[int(answer) - 1]


def yes(prompt):
    return input(f"{prompt} [y/N] ").strip().lower() == "y"


def account_label(account):
    return f"{account['name']}  ({account['subtype']['value']})"


def transaction(business, paying, categories, external_id):
    return {
        "businessId": business["id"],
        "externalId": external_id,
        "date": datetime.date.today().isoformat(),
        "description": f"Flock Tracker trial {external_id[-4:]}",
        "notes": "A test. Safe to delete.",
        "anchor": {"accountId": paying["id"], "amount": "1.25", "direction": "WITHDRAWAL"},
        "lineItems": [
            {"accountId": category["id"], "amount": amount, "balance": "INCREASE",
             "description": f"Trial line {number}"}
            for number, (category, amount) in enumerate(zip(categories, ("1.00", "0.25")), 1)
        ],
    }


def send(token, data):
    """(whether Wave accepted it, what to report)"""
    try:
        body = call(token, CREATE, {"input": data})
    except WaveError as error:
        return False, f"UNKNOWN, look in Wave before trusting this: {error}"
    result = (body.get("data") or {}).get("moneyTransactionCreate") or {}
    if result.get("didSucceed"):
        return True, "accepted"
    problems = [
        f"{e.get('code') or (e.get('extensions') or {}).get('code')}: {e.get('message')}"
        f" {'.'.join(e.get('path') or [])}".rstrip()
        for e in (result.get("inputErrors") or []) + (body.get("errors") or [])
    ]
    return False, "refused: " + ("; ".join(problems) or "no reason given")


def run(token, report):
    businesses = pages(token, BUSINESSES, {}, lambda data: data["businesses"])
    businesses = [b for b in businesses if not b["isArchived"]]
    print("\nYour businesses:")
    for b in businesses:
        line = f"{b['name']}: classic accounting {'YES' if b['isClassicAccounting'] else 'no'}"
        report.append(line)
        print(f"  {line}")
    print("\n'Classic accounting: no' is needed to add expenses. Check this for your real business.")
    print("To go on, pick your TEST business. Nothing has been changed so far.")
    business = choose("Test business", businesses, lambda b: b["name"])
    if business is None:
        return
    if business["isClassicAccounting"]:
        print("This one uses classic accounting, so nothing can be added to it.")
        return

    accounts = pages(token, ACCOUNTS, {"businessId": business["id"]},
                     lambda data: data["business"]["accounts"])
    payers = [a for a in accounts if a["subtype"]["value"] in PAYING_SUBTYPES]
    expenses = [a for a in accounts if a["type"]["value"] == "EXPENSE"]
    if not payers or not expenses:
        print("It has no account to pay from, or no expense category.")
        return

    print(f"\nThis adds test expenses of 1.25 to '{business['name']}'. The API cannot delete them.")
    if input("Type the business name exactly to go on: ").strip() != business["name"].strip():
        print("That does not match. Nothing was changed.")
        return

    print("\nTwo expense categories, for a split of 1.00 and 0.25:")
    first = choose("First category", expenses, account_label)
    second = first and choose("Second category", expenses, account_label)
    if not second:
        return

    asked_again = False
    while True:
        print("\nPaid from:")
        paying = choose("Paying account", payers, account_label)
        if paying is None:
            return
        data = transaction(business, paying, (first, second), str(uuid.uuid4()))
        accepted, outcome = send(token, data)
        line = (f"{data['description']} | {data['date']} | paid from {account_label(paying)} | "
                f"{first['name']} 1.00 + {second['name']} 0.25 | {outcome}")
        report.append(line)
        print(line)
        if accepted and not asked_again:
            asked_again = True
            if yes("Send the very same one again, to see whether Wave refuses a repeat?"):
                _, outcome = send(token, data)
                report.append(f"Same externalId sent again: {outcome}")
                print(report[-1])
        if not yes("Try another paying account, such as an owner or personal one?"):
            return


def main():
    print(__doc__)
    token = getpass.getpass("Wave full access token (not shown): ").strip()
    if not token:
        return
    report = []
    try:
        run(token, report)
    except WaveError as error:
        report.append(f"Stopped: {error}")
    except (KeyboardInterrupt, EOFError):
        print()
    if report:
        print("\n--- Copy from here and send it back ---")
        print("\n".join(report))
        print("--- to here ---")
        if any(line.startswith("Flock Tracker trial") for line in report):
            print("\nIn Wave, check each trial expense: the date, the paying account and whether its")
            print("balance went the right way, the two categories and amounts, and how many there are.")
    print("\nWhen you are done, revoke the token in Wave's developer portal.")


if __name__ == "__main__":
    main()
