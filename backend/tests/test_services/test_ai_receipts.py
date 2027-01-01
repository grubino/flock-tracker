"""The receipt reader, with a stand-in for OpenRouter on localhost. Nothing leaves the machine."""
import base64
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

import openai
import pypdfium2 as pdfium
import pytest
from PIL import Image

from app.ai import client, receipts, try_receipt
from app.models.expense import ExpenseCategory
from app.services.uploads import InvalidUpload

ANSWER = {
    "readable": True,
    "vendor_name": " Valley Feed ",
    "expense_date": "2026-12-14",
    "amount": 27.5,
    "category": "feed",
    "description": "Valley Feed: layer pellets",
    "notes": None,
    "line_items": [
        {"description": "Layer pellets", "category": "feed", "quantity": 2, "unit_price": 12.5, "amount": 25},
        {"description": "Sales tax", "category": "tax", "quantity": None, "unit_price": None, "amount": 2.5},
        {"description": "Loyalty discount", "category": "other", "quantity": None, "unit_price": None, "amount": 0},
    ],
}


def image_bytes(size=(600, 800), mode="RGB", colour="grey", form="JPEG", **options):
    out = BytesIO()
    Image.new(mode, size, colour).save(out, form, **options)
    return out.getvalue()


def pdf_bytes(pages):
    document = pdfium.PdfDocument.new()
    for _ in range(pages):
        document.new_page(612, 792)
    out = BytesIO()
    document.save(out)
    return out.getvalue()


def opened(data):
    return Image.open(BytesIO(data))


@pytest.fixture
def openrouter(monkeypatch):
    """Answers every request with `reply`, and keeps what was sent."""
    class Stand:
        reply = json.dumps(ANSWER)
        finish_reason = "stop"
        requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            Stand.requests.append((self.path, self.headers["Authorization"], body))
            answer = json.dumps({
                "id": "x", "object": "chat.completion", "created": 0, "model": body["model"],
                "choices": [{"index": 0, "finish_reason": Stand.finish_reason,
                             "message": {"role": "assistant", "content": Stand.reply}}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2, "cost": 0.0011},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "AI_MODEL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    monkeypatch.setattr(client, "BASE_URL", f"http://127.0.0.1:{server.server_port}/api/v1")
    yield Stand
    server.shutdown()
    server.server_close()


def test_photo_is_turned_upright_shrunk_and_stripped_of_metadata():
    exif = Image.Exif()
    exif[0x0112] = 6  # turn a quarter to view
    exif[0x8825] = {1: "N", 2: (45.0, 0.0, 0.0)}  # where it was taken
    photo = image_bytes((4000, 3000), exif=exif, comment=b"private")

    [sent] = receipts.to_images(photo)

    image = opened(sent)
    assert image.height > image.width
    assert image.width * image.height <= receipts.MAX_PIXELS * 1.01
    assert not image.getexif() and "comment" not in image.info
    assert b"private" not in sent


def test_long_till_roll_keeps_its_width():
    [sent] = receipts.to_images(image_bytes((900, 4000)))
    assert opened(sent).size == (900, 4000)


def test_transparent_png_goes_onto_white():
    [sent] = receipts.to_images(image_bytes(mode="RGBA", colour=(0, 0, 0, 0), form="PNG"))
    assert opened(sent).getpixel((5, 5)) == (255, 255, 255)


def test_pdf_becomes_one_picture_a_page():
    pages = receipts.to_images(pdf_bytes(2))
    assert len(pages) == 2
    width, height = opened(pages[0]).size
    assert height > width > 1500


@pytest.mark.parametrize("data", [pdf_bytes(6), b"%PDF-1.7 nonsense", b"not a picture", image_bytes(form="GIF")])
def test_files_that_cannot_be_read_are_refused(data):
    with pytest.raises(InvalidUpload):
        receipts.to_images(data)


def test_request_carries_the_privacy_rules_the_picture_and_the_schema(openrouter):
    receipts.read_receipt(image_bytes(), ["Valley Feed", "Tractor Supply"])

    [(path, authorization, body)] = openrouter.requests
    assert path == "/api/v1/chat/completions"
    assert authorization == "Bearer test-key"
    assert body["model"] == client.DEFAULT_MODEL
    assert body["provider"] == {"zdr": True, "data_collection": "deny", "require_parameters": True}
    assert body["reasoning"] == {"effort": "low"}
    assert body["response_format"]["json_schema"]["strict"] is True
    text, picture = body["messages"][0]["content"]
    assert "Tractor Supply" in text["text"]
    assert base64.b64decode(picture["image_url"]["url"].removeprefix("data:image/jpeg;base64,"))[:2] == b"\xff\xd8"


def test_answer_is_tidied_into_expense_fields(openrouter):
    openrouter.reply = "```json\n" + json.dumps(ANSWER) + "\n```"

    reading = receipts.read_receipt(image_bytes())

    assert reading.cost == 0.0011
    assert reading.fields["vendor_name"] == "Valley Feed"
    assert reading.fields["amount"] == "27.50"
    assert reading.fields["expense_date"] == "2026-12-14"
    assert [line["amount"] for line in reading.fields["line_items"]] == ["25.00", "2.50"]


def test_unusable_values_become_blanks(openrouter):
    openrouter.reply = json.dumps(dict(
        ANSWER, expense_date="last Tuesday", amount=1e12, category="Snacks", description=" ", line_items=[]
    ))

    fields = receipts.read_receipt(image_bytes()).fields

    assert fields["expense_date"] is None
    assert fields["amount"] is None
    assert fields["category"] == "other"
    assert fields["description"] == "Valley Feed"


@pytest.mark.parametrize("reply, finish_reason", [
    (json.dumps(dict(ANSWER, readable=False)), "stop"),
    ("I cannot help with that", "stop"),
    ('{"readable": true', "length"),
])
def test_no_fields_are_made_up_from_a_bad_answer(openrouter, reply, finish_reason):
    openrouter.reply, openrouter.finish_reason = reply, finish_reason
    with pytest.raises(receipts.ReadingError):
        receipts.read_receipt(image_bytes())


def test_another_providers_key_is_never_sent(openrouter, monkeypatch):
    monkeypatch.delenv("OPENROUTER_API_KEY")
    monkeypatch.setenv("OPENAI_API_KEY", "someone-elses")
    with pytest.raises(openai.OpenAIError):
        receipts.read_receipt(image_bytes())
    assert openrouter.requests == []


def test_categories_match_the_app():
    assert set(receipts.CATEGORIES) == {category.value for category in ExpenseCategory}
    types = (Path(__file__).parents[3] / "frontend" / "src" / "types" / "index.ts").read_text()
    block = re.search(r"export const ExpenseCategory = \{(.*?)\}", types, re.S).group(1)
    assert set(receipts.CATEGORIES) == set(re.findall(r'"(\w+)"', block))


def test_try_script_reports_each_file(openrouter, tmp_path, capsys):
    good, bad = tmp_path / "good.jpg", tmp_path / "bad.jpg"
    good.write_bytes(image_bytes())
    bad.write_bytes(b"nothing")

    assert try_receipt.main([str(good), str(bad)]) == 1

    out = capsys.readouterr().out
    assert "lines add up to 27.50: matches the total" in out
    assert "FAILED" in out
    assert "Read 1 of 2" in out
