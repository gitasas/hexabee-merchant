'use client';

import { useLang } from '../../../i18n';

export type Letters = { id: 'prepared' | 'mine' | 'standard'; subject: string; body: string }[];
export type LetterValue = { id: string; subject: string; body: string };

export default function LetterEditor({ letters, letter, onChange, note }: {
  letters: Letters; letter: LetterValue; onChange: (l: LetterValue) => void; note: string;
}) {
  const { t } = useLang();
  return (
    <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <strong>{t.ai.letterTitle}</strong>
      {letters.length > 1 && (
        <div className="hb-segment" style={{ marginTop: 10 }}>
          {letters.map(l => (
            <button key={l.id} type="button" className={`hb-btn sm${letter.id === l.id ? ' selected' : ''}`} onClick={() => onChange(l)}>
              {t.ai.letterKind[l.id]}
            </button>
          ))}
        </div>
      )}
      <label className="hb-field" style={{ marginTop: 12 }}>{t.ai.letterSubject}
        <input className="hb-input" maxLength={200} value={letter.subject} onChange={e => onChange({ ...letter, subject: e.target.value })} />
      </label>
      <label className="hb-field">{t.ai.letterBody}
        <textarea className="hb-input" rows={12} maxLength={5000} style={{ height: 'auto', resize: 'vertical', lineHeight: 1.5, fontFamily: 'inherit' }}
          value={letter.body} onChange={e => onChange({ ...letter, body: e.target.value })} />
      </label>
      <p className="hb-note">{note} <a href="/merchant/settings/sending" style={{ textDecoration: 'underline' }}>{t.ai.letterSettings}</a></p>
    </div>
  );
}
