import { useEffect, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { EditableText } from '../types/pdf';
import { askPdf, suggestPdfText } from '../services/api';
import type { PdfAnswer } from '../services/api';
import './PdfAssistant.css';

type Mode = 'grammar' | 'clarity';
type Apply = (line: EditableText, replacement: string) => Promise<void>;

function WritingSuggestion({ sessionId, line, onApply, editing }: {
  sessionId: string; line: EditableText; onApply: Apply; editing: boolean;
}) {
  const [suggestion, setSuggestion] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function generate(mode: Mode) {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setNotice('');
    setSuggestion('');
    try {
      const result = await suggestPdfText(sessionId, line, mode, request.signal);
      if (result.changed) setSuggestion(result.replacement);
      else setNotice('This line already reads well.');
    } catch (error) {
      if (!request.signal.aborted) setNotice(error instanceof Error ? error.message : 'Suggestion failed.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function apply() {
    setBusy(true);
    try {
      await onApply(line, suggestion);
      setSuggestion('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not apply this suggestion.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <blockquote>{line.text}</blockquote>
    <div className="pdf-ai-actions">
      <button disabled={busy || editing} onClick={() => generate('grammar')}>Check grammar</button>
      <button disabled={busy || editing} onClick={() => generate('clarity')}>Improve wording</button>
    </div>
    {busy && <p role="status">Working…</p>}
    {notice && <p role="status">{notice}</p>}
    {suggestion && <section>
      <h3>Suggested wording</h3>
      <blockquote>{suggestion}</blockquote>
      <button className="pdf-ai-primary" disabled={busy || editing} onClick={apply}>Apply to PDF</button>
    </section>}
  </>;
}

type Turn = { question: string; answer: PdfAnswer };

function PdfChat({ sessionId, page, onPage }: { sessionId: string; page: number; onPage: (p: number) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (turns.length) end.current?.scrollIntoView({ block: 'nearest' }); }, [turns]);

  async function send() {
    const value = question.trim();
    if (!value || busy) return;
    controller.current = new AbortController();
    const { signal } = controller.current;
    setBusy(true);
    setError('');
    try {
      const last = turns.at(-1);
      const quote = last?.answer.citations[0]?.quote ?? '';
      const answer = await askPdf(sessionId, page, value, quote && last ? last.question : '', quote, signal);
      setTurns(prev => [...prev, { question: value, answer }]);
      setQuestion('');
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'Could not answer.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return <>
    <div className="pdf-ai-chat-log" role="log" aria-label="PDF conversation">
      {!turns.length && <p>Ask about a detail in this PDF or request its main points. Answers include passages you can check.</p>}
      {turns.map((turn, index) => <div className="pdf-ai-turn" key={index}>
        <h3>{turn.question}</h3>
        {turn.answer.message && <p>{turn.answer.message}</p>}
        {turn.answer.citations.map((citation, i) => <blockquote key={i}>
          {citation.quote}
          <button className="pdf-ai-cite" onClick={() => onPage(citation.page)}>Page {citation.page}</button>
        </blockquote>)}
      </div>)}
      <div ref={end} />
    </div>
    <form onSubmit={e => { e.preventDefault(); send(); }}>
      <label htmlFor="pdf-ai-question">Question about this PDF</label>
      <textarea id="pdf-ai-question" rows={2} maxLength={800} value={question} disabled={busy}
        onChange={e => setQuestion(e.target.value)} placeholder="What is the payment deadline?" />
      <button className="pdf-ai-primary" disabled={busy || !question.trim()}>{busy ? 'Reading PDF…' : 'Ask PDF'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </>;
}

export function PdfAssistant({ sessionId, page, objects, visible, onClose, onApply, onPage, editing }: {
  sessionId: string; page: number; objects: EditableText[]; visible: boolean; onClose: () => void;
  onApply: Apply; onPage: (p: number) => void; editing: boolean;
}) {
  const [tab, setTab] = useState<'writing' | 'chat'>('writing');
  const [selected, setSelected] = useState('');
  const lines = objects.filter(line => line.pageNumber === page && line.text.trim());
  const line = lines.find(item => item.id === selected) ?? lines[0];
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!visible) return;
    const opener = document.activeElement;
    closeButton.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [visible]);
  return <aside hidden={!visible} className="pdf-ai" aria-label="PDF assistant"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header><h2><Sparkles size={17} /> PDF assistant</h2>
      <button ref={closeButton} aria-label="Close PDF assistant" onClick={onClose}><X size={16} /></button>
    </header>
    <div className="pdf-ai-tabs">
      <button aria-pressed={tab === 'writing'} onClick={() => setTab('writing')}>Writing</button>
      <button aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>Chat with PDF</button>
    </div>
    <div hidden={tab !== 'writing'}>
      <label htmlFor="pdf-ai-line">Text on page {page}</label>
      {line ? <>
        <select id="pdf-ai-line" value={line.id} onChange={e => setSelected(e.target.value)}>
          {lines.map(obj => <option key={obj.id} value={obj.id}>{obj.text}</option>)}
        </select>
        <WritingSuggestion key={JSON.stringify([page, line.id, line.text])} sessionId={sessionId}
          line={line} onApply={onApply} editing={editing} />
      </> : <p>Writing suggestions need selectable text on this page.</p>}
    </div>
    <div hidden={tab !== 'chat'}><PdfChat sessionId={sessionId} page={page} onPage={onPage} /></div>
  </aside>;
}
