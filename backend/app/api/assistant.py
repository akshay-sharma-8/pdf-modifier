"""Document-scoped AI endpoints."""
from typing import Literal
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .endpoints import service
from ..services import pdf_assistant

router = APIRouter(prefix="/api/pdf/ai", tags=["PDF assistant"])


class WritingRequest(BaseModel):
    sessionId: str
    page: int = Field(ge=1)
    targetTextId: str = Field(min_length=1, max_length=200)
    originalText: str = Field(min_length=1, max_length=2000)
    mode: Literal["grammar", "clarity"]


class ChatRequest(BaseModel):
    sessionId: str
    page: int = Field(default=1, ge=1)
    question: str = Field(min_length=1, max_length=800)
    previousQuestion: str = Field(default="", max_length=800)
    previousQuote: str = Field(default="", max_length=700)


def session_path(session_id):
    try:
        return service.get_session_file_path(session_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, "PDF session not found.") from exc


@router.post("/suggest")
def suggest(req: WritingRequest):
    return pdf_assistant.suggest(session_path(req.sessionId), req.page, req.targetTextId, req.originalText, req.mode)


@router.post("/chat")
def chat(req: ChatRequest):
    if not req.question.strip():
        raise HTTPException(422, "Enter a question about the PDF.")
    return pdf_assistant.chat(session_path(req.sessionId), req.question.strip(), req.previousQuestion, req.page, req.previousQuote)
