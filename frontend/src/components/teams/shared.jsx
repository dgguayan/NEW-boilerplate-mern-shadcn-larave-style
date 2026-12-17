import { useEffect, useId, useState } from 'react';
import { LoaderCircle, Search, Users } from 'lucide-react';
import { toast } from 'sonner';
import { changeTeams, readTeams, teamError } from '@/api/teams.api';
import { Pagination, fieldClass, initials, useDebounced } from '@/components/admin/shared';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export const label = (value) => String(value ?? '').replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
export const options = (values) => values.map((value) => ({ value, label: label(value) }));
const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const formatDate = (value) => (value ? dateFormat.format(new Date(value)) : '—');
export const dateTime = (value) => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export function toLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export const toTimestamp = (value) => value ? new Date(value).toISOString() : null;
export const bare = (value) => value === '' ? undefined : value;

export function useTeamData(path, params, version = 0, enabled = true) {
  const key = JSON.stringify(params || {});
  const [result, setResult] = useState({});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    readTeams(path, JSON.parse(key), controller.signal)
      .then((value) => !controller.signal.aborted && setResult({ path, key, version, value }))
      .catch((error) => !controller.signal.aborted && setResult({ path, key, version, error: teamError(error) }));
    return () => controller.abort();
  }, [path, key, version, enabled]);
  return enabled && result.path === path && result.key === key ? result : {};
}

export function TeamAvatar({ team, className }) {
  return (
    <Avatar className={cn('size-10 rounded-lg', className)}>
      {team.imageUrl && <AvatarImage src={team.imageUrl} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback className="rounded-lg font-semibold" style={{ backgroundColor: `${team.color || '#6366f1'}22` }}>
        {initials(team.name)}
      </AvatarFallback>
    </Avatar>
  );
}

export function Status({ value }) {
  const tone = {
    active: 'border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    inactive: 'border-transparent bg-muted text-muted-foreground',
    archived: 'border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400',
  }[value];
  return <Badge variant={['blocked', 'overdue', 'trashed'].includes(value) ? 'destructive' : 'outline'} className={tone}>
    {label(value)}
  </Badge>;
}

export function Empty({ title, children, icon: Icon = Users }) {
  return <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
    <Icon className="size-6 text-muted-foreground" aria-hidden="true" />
    <p className="text-sm font-medium">{title}</p>
    {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
  </div>;
}

export function ErrorNotice({ message }) {
  return <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{message}</p>;
}
export function Loading() {
  return <div aria-busy="true" aria-label="Loading Teams data" className="grid gap-2">
    <Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" />
  </div>;
}
export function Load({ result, children }) {
  if (result.error) return <ErrorNotice message={result.error} />;
  if (!result.value) return <Loading />;
  return children(result.value);
}

export function Pages({ data, onPage, name }) {
  if (data.pages <= 1 && data.page === 1) return null;
  return <Pagination page={data.page} pages={data.pages} total={data.total} label={name} onPage={onPage} />;
}

export function SearchBox({ value, onChange, placeholder = 'Search', className }) {
  return <div className={cn('relative min-w-0', className)}>
    <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
    <Input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder}
      aria-label={placeholder} className="pl-9" />
  </div>;
}

export function SelectFilter({ value, onChange, name, items, placeholder }) {
  return <select value={value} onChange={(event) => onChange(event.target.value)} aria-label={name} className={cn(fieldClass, 'w-auto max-w-full')}>
    {placeholder && <option value="">{placeholder}</option>}
    {items.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
}

export function Panel({ title, description, actions, children, className }) {
  return <Card className={cn('min-w-0', className)}>
    <CardHeader className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <CardTitle role="heading" aria-level={2}>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </CardHeader>
    <CardContent className="min-w-0 space-y-3">{children}</CardContent>
  </Card>;
}

export function Field({ label: title, hint, children, className }) {
  const id = useId();
  return <div className={cn('min-w-0 space-y-1', className)}>
    <label htmlFor={id} className="block text-sm font-medium">{title}</label>
    {children(id)}
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
  </div>;
}

function Picker({ config, value, onChange, id }) {
  const [search, setSearch] = useState('');
  const query = useDebounced(search);
  const result = useTeamData(config.path, { ...config.params, q: query }, 0, query.trim().length >= 2);
  const selected = config.multiple ? value || [] : value ? [value] : [];
  const choices = Array.isArray(result.value) ? result.value : (result.value?.items || []);
  const mapped = choices.map(config.map || ((item) => ({ value: item._id, label: item.title || item.name })));
  function select(item) {
    if (config.multiple) onChange([...selected, item]);
    else onChange(item);
    setSearch('');
  }
  const matchable = mapped.filter((item) => item.value && !selected.some((choice) => choice.value === item.value));
  return <div className="space-y-2">
    {selected.length > 0 && <ul className="flex flex-wrap gap-1">
      {selected.map((item) => <li key={item.value}>
        <Button type="button" size="xs" variant="secondary" aria-label={`Remove ${item.label}`}
          onClick={() => onChange(config.multiple ? selected.filter((p) => p.value !== item.value) : null)}>
          {item.label} <span aria-hidden="true">×</span>
        </Button>
      </li>)}
    </ul>}
    <input id={id} type="search" className={fieldClass} value={search} onChange={(event) => setSearch(event.target.value)}
      placeholder={config.placeholder || 'Enter at least two characters'} />
    {result.error && <ErrorNotice message={result.error} />}
    {result.value && (matchable.length ? <ul className="max-h-32 divide-y overflow-auto rounded-lg border">
      {matchable.map((item) => <li key={item.value}>
        <button type="button" className="w-full px-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:bg-muted" onClick={() => select(item)}>
          {item.label}
        </button>
      </li>)}
    </ul> : <p className="text-xs text-muted-foreground">No matching options.</p>)}
  </div>;
}

export function FormFields({ fields, values, setValues }) {
  const set = (name, value) => setValues((old) => ({ ...old, [name]: value }));
  return fields.filter((field) => !field.when || field.when(values)).map((field) => (
    <Field key={field.name} label={field.label} hint={field.hint} className={field.wide ? 'sm:col-span-2' : ''}>
      {(id) => {
        const common = { id, className: fieldClass, value: values[field.name] ?? '', required: field.required,
          onChange: (event) => set(field.name, event.target.value) };
        if (field.picker) return <Picker id={id} config={typeof field.picker === 'function' ? field.picker(values) : field.picker}
          value={values[field.name]} onChange={(value) => set(field.name, value)} />;
        if (field.options) return <select {...common}>
          {field.placeholder && <option value="">{field.placeholder}</option>}
          {(typeof field.options === 'function' ? field.options(values) : field.options).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>;
        if (field.type === 'textarea') return <textarea {...common} className={cn(fieldClass, 'h-auto py-2')} rows={field.rows || 3} maxLength={field.maxLength} />;
        if (field.type === 'checkbox') return <input id={id} type="checkbox" className="size-4 accent-primary" checked={Boolean(values[field.name])}
          onChange={(event) => set(field.name, event.target.checked)} />;
        return <input {...common} type={field.type || 'text'} maxLength={field.maxLength} min={field.min} max={field.max} step={field.step} />;
      }}
    </Field>
  ));
}

export function ActionDialog({ action, onClose, onChanged }) {
  const [values, setValues] = useState(action?.values || {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const formId = useId();
  if (!action) return null;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = action.payload ? action.payload(values) : values;
      const result = await changeTeams(action.method || 'post', action.path, data);
      toast.success(action.success || 'Changes saved');
      onChanged?.();
      onClose();
      action.onSuccess?.(result);
    } catch (err) {
      setError(err.response ? teamError(err) : err.message);
      if (err.response?.status === 409) onChanged?.();
    } finally {
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{action.title}</DialogTitle>
        <DialogDescription>{action.description || 'Review the details and save your changes.'}</DialogDescription>
      </DialogHeader>
      <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
        <FormFields fields={action.fields || []} values={values} setValues={setValues} />
        {action.render?.(values, setValues)}
        {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
      </form>
      <DialogFooter>
        <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant={action.danger ? 'destructive' : 'default'} type="submit" form={formId} disabled={busy}>
          {busy && <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />}{action.submit || 'Save changes'}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
