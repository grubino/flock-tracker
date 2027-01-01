"""The question loop, with the model and the database replaced."""
import json
import re
from pathlib import Path

import pytest
from openai.types.chat import ChatCompletion

from app.ai import client, questions

ROLES_SQL = (Path(__file__).parents[3] / "systemd" / "ai-db-roles.sql").read_text()


def completion(content=None, query=None):
    message = {"role": "assistant", "content": content}
    if query is not None:
        message["tool_calls"] = [{
            "id": "call-1", "type": "function",
            "function": {"name": "run_sql", "arguments": json.dumps({"query": query})},
        }]
        message["reasoning_details"] = [{"type": "reasoning.text", "text": "thinking"}]
    return ChatCompletion.model_validate({
        "id": "x", "object": "chat.completion", "created": 0, "model": "m",
        "choices": [{"index": 0, "finish_reason": "stop", "message": message}],
    })


@pytest.fixture
def model(monkeypatch):
    """Answers with `model.replies` in turn, then repeats the last. Keeps what it was sent."""
    class Model:
        replies = []
        requests = []

    def complete(messages, **options):
        Model.requests.append((list(messages), options))
        return Model.replies.pop(0) if len(Model.replies) > 1 else Model.replies[0]

    monkeypatch.setattr(client, "complete", complete)
    monkeypatch.setenv("AI_QUERY_DATABASE_URL", "postgresql://reader@localhost/farm")
    return Model


def test_the_query_result_goes_back_to_the_model(model, monkeypatch):
    monkeypatch.setattr(questions, "run_sql", lambda query, url: {"columns": ["n"], "rows": [[4]]})
    model.replies = [completion(query="SELECT count(*) FROM animals"), completion("Four animals.")]

    answer = questions.answer_question("How many animals?")

    assert answer == {"answer": "Four animals.", "sql": "SELECT count(*) FROM animals"}
    messages, options = model.requests[1]
    assert messages[2]["reasoning_details"][0]["text"] == "thinking"
    assert messages[3] == {"role": "tool", "tool_call_id": "call-1", "content": '{"columns": ["n"], "rows": [[4]]}'}
    assert options["tool_choice"] == "auto"


def test_a_refused_query_is_explained_to_the_model_and_not_reported(model):
    model.replies = [completion(query="DELETE FROM animals"), completion("I can only read.")]

    assert questions.answer_question("Delete them")["sql"] is None
    assert "Only SELECT" in model.requests[1][0][3]["content"]


def test_a_model_that_never_answers_is_stopped(model, monkeypatch):
    monkeypatch.setattr(questions, "run_sql", lambda query, url: {"rows": []})
    model.replies = [completion(query="SELECT 1")]

    with pytest.raises(questions.QuestionError):
        questions.answer_question("?")
    assert len(model.requests) == questions.MAX_ROUNDS + 1
    assert model.requests[-1][1]["tool_choice"] == "none"


def test_no_question_is_answered_through_the_servers_own_connection(model, monkeypatch):
    monkeypatch.delenv("AI_QUERY_DATABASE_URL")
    with pytest.raises(questions.QuestionError):
        questions.answer_question("?")
    assert model.requests == []


@pytest.mark.parametrize("query", [
    "SELECT 1; DELETE FROM animals", "SELECT 1; COMMIT", "DELETE FROM animals", "SET ROLE postgres",
    "selectx", "", "SELECT ';'",
])
def test_queries_that_are_refused(query):
    with pytest.raises(questions.QueryError):
        questions.check_sql(query)


@pytest.mark.parametrize("query", ["select 1", "  SELECT 1 ; ", "With a AS (SELECT 1) SELECT * FROM a"])
def test_queries_that_are_passed_on(query):
    assert questions.check_sql(query)


def test_the_model_is_told_of_the_farm_tables_only():
    schema = questions.schema_text()
    assert [line.split("(")[0] for line in schema.splitlines()] == list(questions.TABLES)
    assert "-> users" not in schema
    assert "SHEEP|CHICKEN|HIVE" in schema
    assert not {"users", "orders", "order_items", "livestreams", "receipts", "photographs"} & set(questions.TABLES)


def test_the_database_grants_the_same_tables():
    grant = re.search(r"GRANT SELECT ON\s+([\w\s,]+?)\s+TO flock_ai_ro;", ROLES_SQL).group(1)
    assert {name.strip() for name in grant.split(",")} == set(questions.TABLES)
