import asyncio

import fitz
import pytest
from fastapi import HTTPException

from backend.app.api import assistant, endpoints
from backend.app.services import pdf_assistant as ai
from backend.app.services.pdf_service import PDFService


@pytest.fixture
def session(tmp_path, monkeypatch):
    service = PDFService(str(tmp_path))
    monkeypatch.setattr(assistant, "service", service)
    monkeypatch.setattr(endpoints, "service", service)
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 65), "She manage the class.")
        doc.new_page().insert_text((40, 65), "Payment is due in 30 days.")
        session_id = service.create_session("class.pdf", doc.tobytes())["sessionId"]
    line = service.analyze_session_page(session_id, 1)["textObjects"][0]
    return service, session_id, line


def writing(session_id, line):
    return assistant.WritingRequest(sessionId=session_id, page=1, targetTextId=line["id"],
                                    originalText=line["text"], mode="grammar")


def test_suggestion_requires_confirmation_and_exact_target(session, monkeypatch):
    service, session_id, line = session
    monkeypatch.setattr(ai, "ask_local_model", lambda *args: ai.Revision(replacement="She manages the class."))
    result = assistant.suggest(writing(session_id, line))
    assert result["changed"]
    assert service.analyze_session_page(session_id, 1)["textObjects"][0]["text"] == line["text"]
    edit = endpoints.EditRequest(sessionId=session_id, page=1, targetTextId=line["id"],
                                 originalText=line["text"], newText=result["replacement"], requireExactTarget=True)
    assert asyncio.run(endpoints.edit_text(edit))["success"]
    with pytest.raises(HTTPException) as stale:
        asyncio.run(endpoints.edit_text(edit))
    assert stale.value.status_code == 409
    assert service.undo_edit(session_id)


def test_chat_accepts_only_quotes_in_current_pdf(session, monkeypatch):
    _, session_id, _ = session
    def answer(instruction, data, schema):
        source = next(s for s in data["sources"] if s["page"] == 2)
        return ai.Evidence(citations=[
            ai.Citation(source=source["source"], quote="Payment is due in 30 days."),
            ai.Citation(source=source["source"], quote="Payment is due tomorrow."),
            ai.Citation(source=999, quote="Invented source."),
        ])
    monkeypatch.setattr(ai, "ask_local_model", answer)
    response = assistant.chat(assistant.ChatRequest(sessionId=session_id, question="When is payment due?"))
    assert response["citations"] == [{"page": 2, "quote": "Payment is due in 30 days."}]


def test_no_cross_session_or_unverified_answer(session, monkeypatch):
    service, session_id, _ = session
    with fitz.open() as doc:
        doc.new_page().insert_text((40, 65), "The second document discusses apples.")
        other = service.create_session("other.pdf", doc.tobytes())["sessionId"]
    def answer(instruction, data, schema):
        assert all("apples" not in s["text"] for s in data["sources"])
        return ai.Evidence(citations=[ai.Citation(source=1, quote="A recipe from outside the document.")])
    monkeypatch.setattr(ai, "ask_local_model", answer)
    assert other != session_id
    result = assistant.chat(assistant.ChatRequest(sessionId=session_id, question="Write a recipe"))
    assert result["citations"] == [] and result["message"]


def test_scan_does_not_call_model(session, monkeypatch):
    service, _, _ = session
    with fitz.open() as doc:
        doc.new_page()
        session_id = service.create_session("scan.pdf", doc.tobytes())["sessionId"]
    monkeypatch.setattr(ai, "ask_local_model", lambda *args: pytest.fail("Unexpected model call"))
    assert "no extractable text" in assistant.chat(assistant.ChatRequest(sessionId=session_id, question="Summary?"))["message"]


def test_modified_numbers_are_rejected(session, monkeypatch):
    service, session_id, _ = session
    line = service.analyze_session_page(session_id, 2)["textObjects"][0]
    monkeypatch.setattr(ai, "ask_local_model", lambda *args: ai.Revision(replacement="Payment is due in 60 days."))
    with pytest.raises(HTTPException) as invalid:
        ai.suggest(service.get_session_file_path(session_id), 2, line["id"], line["text"], "clarity")
    assert invalid.value.status_code == 422


def test_missing_model_service_gives_actionable_error(session, monkeypatch):
    from urllib.error import URLError
    def unavailable(*args, **kwargs):
        raise URLError("Offline")
    monkeypatch.setattr(ai, "urlopen", unavailable)
    _, session_id, line = session
    with pytest.raises(HTTPException) as error:
        assistant.suggest(writing(session_id, line))
    assert error.value.status_code == 503 and "Start Ollama" in error.value.detail



def test_specific_question_prioritizes_the_matching_page(session):
    service, session_id, _ = session
    pages, needs_review = ai.passages(service.get_session_file_path(session_id), "When is payment due?", "", 1)
    assert [number for number, _ in pages] == [2]
    assert not needs_review


def test_irrelevant_verbatim_quote_is_rejected_for_unrelated_question(session, monkeypatch):
    _, session_id, _ = session
    def model(instruction, data, schema):
        if schema is ai.Relevance:
            return ai.Relevance(answers_question=False)
        return ai.Evidence(citations=[ai.Citation(source=1, quote=data["sources"][0]["text"])])
    monkeypatch.setattr(ai, "ask_local_model", model)
    result = assistant.chat(assistant.ChatRequest(sessionId=session_id, question="Bake me a chocolate cake."))
    assert not result["citations"] and result["message"]
