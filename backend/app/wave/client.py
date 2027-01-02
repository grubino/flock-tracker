"""The few things Flock Tracker asks of Wave. Standard library only.

    python -m app.wave.client    reads a token on standard input and lists its businesses
"""
import errno
import json
import socket
import ssl
import sys
import urllib.error
import urllib.request
from typing import NamedTuple, Optional

URL = "https://gql.waveapps.com/graphql/public"
TIMEOUT = 30

BUSINESSES = """query($page: Int!) {
  businesses(page: $page, pageSize: 50) {
    pageInfo { totalPages }
    edges { node { id name isClassicAccounting isArchived } }
  }
}"""

ACCOUNTS = """query($businessId: ID!, $page: Int!) {
  business(id: $businessId) {
    accounts(page: $page, pageSize: 50) {
      pageInfo { totalPages }
      edges { node { id name isArchived type { value } subtype { value } currency { code } } }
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

# Errors that mean Wave turned the request away without acting on it
REFUSALS = {"GRAPHQL_VALIDATION_FAILED", "GRAPHQL_PARSE_FAILED", "UNAUTHENTICATED", "FORBIDDEN",
            "VARIABLE_VALUE", "BAD_USER_INPUT", "NOT_FOUND"}


class WaveError(Exception):
    """No usable answer. `not_sent`: Wave certainly did not act on the request."""

    def __init__(self, message: str, not_sent: bool = False):
        super().__init__(message)
        self.not_sent = not_sent


class Outcome(NamedTuple):
    state: str  # "sent", "failed" (Wave does not have it) or "unknown" (it may)
    error: Optional[str] = None
    transaction_id: Optional[str] = None


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """A followed redirect would carry the token to wherever it points."""

    def redirect_request(self, *args, **kwargs):
        return None


def _never_connected(reason) -> bool:
    if isinstance(reason, (ConnectionRefusedError, socket.gaierror, ssl.SSLCertVerificationError)):
        return True
    return isinstance(reason, OSError) and reason.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH)


def call(token: str, query: str, variables: dict) -> dict:
    """The response body, which may hold "errors". WaveError if there is none to use."""
    request = urllib.request.Request(
        URL,
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "flock-tracker",
        },
    )
    status = 200
    try:
        with urllib.request.build_opener(_NoRedirects).open(request, timeout=TIMEOUT) as response:
            text = response.read()
    except urllib.error.HTTPError as error:
        status = error.code
        try:
            text = error.read()
        except OSError:
            text = b""
    except urllib.error.URLError as error:
        raise WaveError(f"Wave could not be reached ({type(error.reason).__name__})",
                        not_sent=_never_connected(error.reason))
    except ValueError:  # a token that cannot go in a header
        raise WaveError("The Wave token is not usable", not_sent=True)
    except Exception as error:  # cut off while answering, in any of several ways
        raise WaveError(f"No answer from Wave ({type(error).__name__})")

    # A server error says nothing about what was done first; other refusals mean nothing was
    refused = 400 <= status < 500 and status != 408
    if status >= 300 and not refused:
        raise WaveError(f"Wave answered HTTP {status}")
    try:
        body = json.loads(text)
        if not isinstance(body, dict):
            raise ValueError
    except ValueError:
        raise WaveError(f"Wave answered HTTP {status} with nothing readable", not_sent=refused)
    return body


def _messages(errors) -> str:
    return "; ".join(str(e.get("message") or e.get("code") or "?") for e in errors)[:500]


def _read(token: str, query: str, variables: dict) -> dict:
    body = call(token, query, variables)
    if body.get("errors") or not body.get("data"):
        raise WaveError(_messages(body.get("errors") or []) or "Wave sent no data")
    return body["data"]


def _pages(token: str, query: str, variables: dict, find) -> list:
    nodes, page = [], 1
    while True:
        connection = find(_read(token, query, {**variables, "page": page}))
        if connection is None:
            raise WaveError("There is no such business for this token")
        nodes += [edge["node"] for edge in connection["edges"]]
        if page >= (connection["pageInfo"]["totalPages"] or 1):
            return nodes
        page += 1


def businesses(token: str) -> list:
    return _pages(token, BUSINESSES, {}, lambda data: data["businesses"])


def accounts(token: str, business_id: str) -> list:
    return _pages(token, ACCOUNTS, {"businessId": business_id},
                  lambda data: (data["business"] or {}).get("accounts"))


def create_transaction(token: str, business_id: str, request: dict) -> Outcome:
    try:
        body = call(token, CREATE, {"input": {**request, "businessId": business_id}})
    except WaveError as error:
        return Outcome("failed" if error.not_sent else "unknown", str(error))

    result = (body.get("data") or {}).get("moneyTransactionCreate") or {}
    if result.get("didSucceed"):
        return Outcome("sent", transaction_id=(result.get("transaction") or {}).get("id"))

    problems = result.get("inputErrors") or []
    if result.get("didSucceed") is False and problems:
        # Wave has it from an earlier try whose answer was lost
        if any("externalId" in (p.get("path") or []) and "already exists" in (p.get("message") or "")
               for p in problems):
            return Outcome("sent")
        return Outcome("failed", _messages(problems))

    errors = body.get("errors") or []
    codes = {(e.get("extensions") or {}).get("code") for e in errors}
    if errors and codes <= REFUSALS:
        return Outcome("failed", _messages(errors))
    return Outcome("unknown", _messages(errors) or "Wave's answer could not be understood")


if __name__ == "__main__":
    try:
        for business in businesses(sys.stdin.readline().strip()):
            if not business["isArchived"]:
                classic = "classic" if business["isClassicAccounting"] else "ok"
                print(f"{business['id']}\t{classic}\t{business['name']}")
    except WaveError as error:
        sys.exit(str(error))
