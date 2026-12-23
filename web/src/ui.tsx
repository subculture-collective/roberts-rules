import { useId, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';

const buttonLook = 'inline-flex min-h-11 items-center justify-center rounded px-4 py-2 text-base font-bold disabled:cursor-not-allowed disabled:opacity-50';
export const controlLook = 'min-h-11 w-full rounded border border-line bg-surface-raised px-3 py-2 text-base';

export function Button({ look = 'plain', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: 'main' | 'plain' }) {
  return <button type="button" {...props} className={`${buttonLook} ${look === 'main' ? 'bg-ink text-surface' : 'border border-ink bg-surface-raised'} ${className}`}/>;
}

/** `anchor` is for links to this panel. */
export function Panel({ title, children, tone = 'plain', anchor }: { title: string; children: ReactNode; tone?: 'plain' | 'strong'; anchor?: string }) {
  const id = useId();
  return <section id={anchor} aria-labelledby={id} className={`rounded-lg p-4 sm:p-5 ${tone === 'strong' ? 'border-2 border-ink bg-surface-raised' : 'border border-line'}`}>
    <h2 id={id} className="font-heading text-xl font-bold">{title}</h2>
    <div className="mt-3 space-y-3">{children}</div>
  </section>;
}

export function Notice({ tone = 'warn', children }: { tone?: 'ok' | 'warn' | 'danger'; children: ReactNode }) {
  const look = { ok: 'bg-ok-tint text-ok-text', warn: 'bg-warn-tint text-warn-text', danger: 'bg-danger-tint text-danger-text' }[tone];
  return <p className={`rounded px-3 py-2 ${look}`}>{children}</p>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="space-y-1"><label htmlFor={id} className="block font-bold">{label}</label>{hint && <p className="text-sm text-ink-muted">{hint}</p>}{children(id)}</div>;
}

export type FormField<Name extends string> = { name: Name; label: string; hint?: string; value?: string } & (
  | { kind: 'text' | 'long'; optional?: boolean }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'choice'; options: readonly { value: string; label: string }[] }
);

/** A button that opens a short form. `onSubmit` says whether it worked; if not, the form keeps what was typed. `about` tells screen readers apart buttons with the same label. */
export function FormAction<Name extends string>({ label, about, submitLabel = label, note, fields, disabled, onSubmit }: {
  label: string; about?: string; submitLabel?: string; note?: string; fields: readonly FormField<Name>[]; disabled: boolean; onSubmit: (values: Record<Name, string>) => Promise<boolean>;
}) {
  const [form, setForm] = useState<'unused' | 'open' | 'closed'>('unused');
  const fullLabel = about ? `${label}: ${about}` : label;
  // Closing the form puts keyboard focus back on the button that opened it.
  if (form !== 'open') return <Button autoFocus={form === 'closed'} aria-label={about && fullLabel} disabled={disabled} onClick={() => setForm('open')}>{label}</Button>;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values = Object.fromEntries(fields.map(({ name }) => [name, String(data.get(name) ?? '').trim()])) as Record<Name, string>;
    if (await onSubmit(values)) setForm('closed');
  }
  return <form aria-label={fullLabel} onSubmit={(event) => void submit(event)} className="w-full space-y-3 rounded border border-line bg-surface p-3">
    {note && <p>{note}</p>}
    {fields.map((field, index) => <Field key={field.name} label={field.label} hint={field.hint}>{(id) => {
      const shared = { id, name: field.name, defaultValue: field.value, autoFocus: index === 0, className: controlLook };
      if (field.kind === 'choice') return <select {...shared}>{field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>;
      if (field.kind === 'number') return <input {...shared} type="number" inputMode="numeric" min={field.min} max={field.max} required/>;
      // A pattern that needs one visible character: `required` alone accepts spaces.
      return field.kind === 'long'
        ? <textarea {...shared} rows={3} maxLength={10_000} required={!field.optional}/>
        : <input {...shared} type="text" maxLength={200} required={!field.optional} pattern={field.optional ? undefined : '.*\\S.*'}/>;
    }}</Field>)}
    <div className="flex flex-wrap gap-2"><Button type="submit" look="main" disabled={disabled}>{submitLabel}</Button><Button onClick={() => setForm('closed')}>Cancel</Button></div>
  </form>;
}

/** The separate lines of a text area, without blanks and repeats. */
export function lines(value: FormDataEntryValue | null): string[] {
  return [...new Set(String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean))];
}
