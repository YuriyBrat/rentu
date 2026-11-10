'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, MenuItem, Stack, TextField, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { useSession } from 'next-auth/react';
import PropertyForm from './PropertyForm6';
import PropertyIdentityPreview, { PropertyIdentityDetails, propertyStageLabel } from './PropertyIdentityPreview';
import { useCRMTheme } from '@/app/(crm)/crm/context/CRMThemeContext';
import { uploadParsingIntakeImages } from '@/utils/crm/propertyApi';
import { REVIEW_REASONS, identityId } from '@/utils/crm/parsingIdentity.mjs';
import { toDatetimeLocal } from './communications/communicationMeta';

async function request(url, body, signal) {
   const response = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal } : { signal, cache: 'no-store' });
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || 'Не вдалося зберегти зміни.');
   return result;
}

// From parsing: review/link the canonical record. From Objects: choose a canonical advertisement.
export default function ParsingObjectDialog({ leadId, property: targetProperty, onClose, onSaved }) {
   const { theme } = useCRMTheme();
   const { data: session } = useSession();
   const [data, setData] = useState(null), [step, setStep] = useState(targetProperty ? 'canonical' : 'overview');
   const [employees, setEmployees] = useState([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
   const [q, setQ] = useState(targetProperty?.location_text || targetProperty?.title || ''), [candidates, setCandidates] = useState([]), [selected, setSelected] = useState(null), [includeNew, setIncludeNew] = useState(false), [searching, setSearching] = useState(false);
   const [note, setNote] = useState(''), [reason, setReason] = useState('owner_not_ready'), [occurredAt, setOccurredAt] = useState(() => toDatetimeLocal());
   const [confirmDraftMerge, setConfirmDraftMerge] = useState(false);
   const [preview, setPreview] = useState(null);
   const intake = useRef({ submissionId: globalThis.crypto.randomUUID(), propertyId: null, uploadedFiles: new Map() });
   const saving = useRef(false);
   const errorRef = useRef(null);
   useEffect(() => { if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [error]);
   const canonicalId = identityId(data?.canonical) || leadId;
   const fieldSx = { '& .MuiInputBase-root, & .MuiInputLabel-root, & .MuiSelect-icon': { color: `${theme.text} !important` }, '& input': { WebkitTextFillColor: theme.text }, '& fieldset': { borderColor: theme.border } };

   useEffect(() => {
      const sourceId = leadId || identityId(targetProperty?.sourceLeadId);
      if (!sourceId) return;
      const controller = new AbortController();
      request(`/api/crm/parsing/${sourceId}/object`, null, controller.signal).then(setData).catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
      return () => controller.abort();
   }, [leadId, targetProperty?.sourceLeadId]);
   useEffect(() => {
      if (step !== 'taken') return;
      const controller = new AbortController();
      fetch('/api/crm/employees', { signal: controller.signal }).then(response => response.json()).then(result => setEmployees(result.items || result.employees || []))
         .catch(() => { if (!controller.signal.aborted) setError('Не вдалося завантажити працівників. Спробуй ще раз.'); });
      return () => controller.abort();
   }, [step]);
   useEffect(() => {
      if (!['canonical', 'link'].includes(step)) return;
      const controller = new AbortController();
      setSelected(null); setCandidates([]);
      setSearching(false);
      if (q.trim().length < 2) return;
      setSearching(true);
      const timer = setTimeout(async () => {
         try {
            const params = new URLSearchParams({ q: q.trim(), pageSize: '12', catalog: 'agency', includeNew: String(includeNew), exclude: canonicalId || '' });
            const result = await request(step === 'canonical' ? `/api/crm/parsing/candidates?${params}` : `/api/crm/properties?${params}`, null, controller.signal);
            if (!controller.signal.aborted) setCandidates((result.items || []).filter(item => step === 'canonical' || identityId(item) !== identityId(data?.property)));
         } catch (failure) { if (!controller.signal.aborted) setError(failure.message); }
         finally { if (!controller.signal.aborted) setSearching(false); }
      }, 300);
      return () => { clearTimeout(timer); controller.abort(); };
   }, [q, includeNew, step, canonicalId, data?.property?._id]);

   async function close() {
      if (saving.current) return;
      if (intake.current.propertyId && canonicalId) {
         try { await request(`/api/crm/parsing/${canonicalId}/object`, { action: 'cancel', submissionId: intake.current.submissionId }); }
         catch (failure) { setError(failure.message); return; }
      }
      onClose();
   }
   async function run(task) {
      if (saving.current) return;
      saving.current = true; setBusy(true); setError('');
      try { await task(); await onSaved?.(); onClose(); }
      catch (failure) { setError(failure.message); }
      finally { saving.current = false; setBusy(false); }
   }
   const post = body => request(`/api/crm/parsing/${canonicalId}/object`, body);
   async function take(payload) {
      await run(async () => {
         const assignee = payload.assignee || session?.user?.employeeId;
         if (!assignee) throw new Error('Обери відповідального працівника.');
         const prepared = await post({ action: 'prepare', submissionId: intake.current.submissionId, assignee });
         if (prepared.completed) return;
         intake.current.propertyId = prepared.propertyId;
         const propertyData = await uploadParsingIntakeImages(canonicalId, intake.current.submissionId, payload, intake.current.uploadedFiles);
         await post({ action: 'review', result: 'taken', submissionId: intake.current.submissionId, propertyData, occurredAt: payload.originAction?.occurredAt ? new Date(`${payload.originAction.occurredAt}T00:00:00`).toISOString() : new Date(occurredAt).toISOString(), assignee, isPublic: !!payload.isPublic, note: payload.originAction?.note || note });
      });
   }
   const review = () => run(() => post({ action: 'review', result: step, submissionId: intake.current.submissionId, occurredAt: new Date(occurredAt).toISOString(), reason, note }));
   const link = () => run(() => targetProperty
      ? request(`/api/crm/parsing/${selected._id}/object`, { action: 'link', propertyId: targetProperty._id, confirmDraftMerge })
      : post({ action: 'link', propertyId: selected._id, confirmDraftMerge }));
   const title = { overview: 'Огляд і картка об’єкта', taken: 'Взяти об’єкт у роботу', not_taken: 'Оглянув — не взяв', not_held: 'Огляд не відбувся', link: 'Прив’язати до наявного об’єкта', canonical: 'Прив’язати оголошення з парсингу' }[step];
   const initialData = data && { ...data.initialData, actualityGroup: 'active', actualityStatus: 'Актуальний. Оглянутий! В роботі', assignee: session?.user?.employeeId || '', originAction: { kind: 'review', occurredAt: toDatetimeLocal().slice(0, 10), note: '' } };

   return <><Dialog open onClose={close} fullWidth maxWidth={step === 'taken' ? 'md' : 'sm'} disableScrollLock PaperProps={{ sx: { bgcolor: theme.bgPanel, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 3, m: { xs: 1, sm: 3 }, width: { xs: 'calc(100% - 16px)', sm: '100%' } } }}>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>{title}<IconButton aria-label="Закрити форму об’єкта" disabled={busy} onClick={close} sx={{ color: theme.text }}><CloseRoundedIcon /></IconButton></DialogTitle>
      <DialogContent>
         <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert ref={errorRef} severity="error">{error}{intake.current.propertyId && ' Картку ще не переведено в РС. Повтори збереження — новий об’єкт не створиться.'}</Alert>}
            {leadId && !data && !error && <CircularProgress aria-label="Завантаження об’єкта" />}
            {data && step === 'overview' && <>
               <Typography fontWeight={700}>{data.canonical.title || data.canonical.location_text}</Typography>
               <PropertyIdentityDetails item={data.canonical} isLead />
               <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
                  <Typography variant="body2">Еталон · інших оголошень: {data.duplicateCount}</Typography>
                  <Button size="small" onClick={() => setPreview({ item: data.canonical, isLead: true })}>Прев’ю оголошення</Button>
               </Stack>
               {data.property ? <Box sx={{ border: `1px solid ${theme.border}`, borderRadius: 2, p: 2 }}>
                  <Stack spacing={1}>
                     <Typography variant="overline" sx={{ color: theme.textSoft }}>Уже пов’язана картка · {propertyStageLabel(data.property)}</Typography>
                     <Typography fontWeight={700}>{data.property.title}</Typography>
                     <PropertyIdentityDetails item={data.property} showId />
                     {['base', 'inspection'].includes(data.property.crmStage) && !data.property.assignee && <Typography variant="body2" sx={{ color: theme.textSoft }}>Це початкова картка, збережена за попередньою логікою. Нові записи Бази залишаються в парсингу. Наявну картку можна доповнити та взяти в роботу.</Typography>}
                     <Button variant="outlined" onClick={() => setPreview({ item: data.property })}>Переглянути картку об’єкта</Button>
                  </Stack>
               </Box> : <Alert severity="info">Оголошення зберігається в парсингу та Базі. Картка об’єкта створиться лише після «Зберегти та взяти в роботу». Якщо об’єкт уже внесено — прив’яжи його.</Alert>}
               {data.canonical.inspectionReview?.result && <Alert severity="info">Останній результат: {({ taken: 'взято в роботу', not_taken: 'оглянутий — не взято', not_held: 'огляд не відбувся' })[data.canonical.inspectionReview.result]} · {data.canonical.inspectionReview.employeeName}<br />{data.canonical.inspectionReview.note || REVIEW_REASONS.find(([key]) => key === data.canonical.inspectionReview.reason)?.[1]}</Alert>}
               {data.canReview && !['rs', 'ds', 'zs'].includes(data.property?.crmStage) && <>
                  <Button variant="contained" onClick={() => setStep('taken')}>Взяти в роботу</Button>
                  <Button variant="outlined" onClick={() => setStep('not_taken')}>Оглянув — не взяв</Button>
                  <Button onClick={() => setStep('not_held')}>Огляд не відбувся</Button>
               </>}
               {data.canReview && (!data.property || data.canReplaceDraft) && <Button onClick={() => { setStep('link'); setQ(data.canonical.location_text || data.canonical.title || ''); }}>{data.property ? 'Обрати вже внесений об’єкт замість початкової картки' : 'Прив’язати до наявного об’єкта'}</Button>}
               {data.property && ['rs', 'ds', 'zs'].includes(data.property.crmStage) && <Button component="a" href={`/crm/objects3?property=${data.property._id}`}>Відкрити на сторінці «Об’єкти»</Button>}
            </>}
            {step === 'taken' && data && <>
               <Alert severity="info">Дані можна уточнити. Фото оголошення з парсингу сюди не переносимо — додай свої. Після збереження картка з’явиться в «Об’єктах» у стадії РС.</Alert>
               <PropertyForm initialData={initialData} employees={employees} mode="edit" formMode="intake" onSubmit={take} onCancel={close} submitLabel="Зберегти та взяти в роботу" />
            </>}
            {['not_taken', 'not_held'].includes(step) && <>
               <TextField label={step === 'not_held' ? 'Дата зустрічі' : 'Дата огляду'} type="datetime-local" value={occurredAt} onChange={event => setOccurredAt(event.target.value)} InputLabelProps={{ shrink: true }} sx={fieldSx} />
               {step === 'not_taken' && <TextField select label="Причина" value={reason} onChange={event => setReason(event.target.value)} sx={fieldSx}>{REVIEW_REASONS.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>}
               <TextField label={step === 'not_held' ? 'Чому огляд не відбувся' : 'Коментар до огляду'} multiline minRows={3} value={note} onChange={event => setNote(event.target.value)} sx={fieldSx} />
               <Typography variant="body2">{step === 'not_taken' ? 'Картка залишиться в базі як «Оглянутий · Вільний», із датою, автором і причиною.' : 'Зустріч не рахуватиметься проведеним оглядом. Резерв буде знято.'}</Typography>
            </>}
            {['canonical', 'link'].includes(step) && <>
               <Typography fontWeight={700}>{targetProperty?.title || data?.canonical.title}</Typography>
               {targetProperty && <PropertyIdentityDetails item={targetProperty} />}
               {targetProperty && data && <Alert severity="info">Цей об’єкт уже має еталон: {data.canonical.title}. Тут можна додати інше оголошення до його групи. Інших оголошень: {data.duplicateCount}.</Alert>}
               {step === 'link' && data?.property && <Alert severity="warning">Картка вже пов’язана з Базою. Ця дія потрібна лише якщо ти раніше окремо вніс цей самий об’єкт. Після підтвердження початкова порожня картка залишиться в архіві, а еталон буде пов’язаний з обраним об’єктом.</Alert>}
               <TextField autoFocus label="Пошук за адресою, телефоном або ID" value={q} onChange={event => setQ(event.target.value)} sx={fieldSx} />
               {step === 'canonical' && <FormControlLabel control={<Checkbox checked={includeNew} onChange={event => setIncludeNew(event.target.checked)} />} label="Показати також нові оголошення" />}
               {searching && <CircularProgress size={22} aria-label="Пошук прив’язки" />}
               {candidates.map(item => <Box key={item._id} data-candidate-id={item._id} sx={{ border: `1px solid ${identityId(selected) === identityId(item) ? theme.accent : theme.border}`, borderRadius: 2, p: 2, bgcolor: identityId(selected) === identityId(item) ? theme.hover : 'transparent' }}>
                  <Stack spacing={1}>
                     <Typography fontWeight={700}>{item.title || item.location_text}</Typography>
                     <PropertyIdentityDetails item={item} isLead={step === 'canonical'} showId />
                     {step === 'canonical' && <Typography variant="caption" sx={{ color: theme.textSoft }}>Інших оголошень: {item.duplicateCount || 0}{item.propertyId ? ` · Пов’язана картка: ${item.propertyId.title}` : ''}</Typography>}
                     <Stack direction="row" spacing={1}>
                        <Button variant={identityId(selected) === identityId(item) ? 'contained' : 'outlined'} onClick={() => { setSelected(item); setConfirmDraftMerge(false); }}>{identityId(selected) === identityId(item) ? 'Обрано' : 'Вибрати'}</Button>
                        <Button onClick={() => setPreview({ item, isLead: step === 'canonical' })}>Переглянути картку</Button>
                     </Stack>
                  </Stack>
               </Box>)}
               {!searching && q.trim().length >= 2 && !candidates.length && <Typography>Нічого не знайдено. Спробуй телефон або коротшу адресу.</Typography>}
               {selected && <Alert severity="info">Прив’язати «{targetProperty?.title || data?.canonical.title}» до «{selected.title || selected.location_text}»? Дані та фото об’єкта збережуться. {step === 'canonical' && ['raw', 'processing', 'called'].includes(selected.stage) && 'Нове оголошення стане еталоном.'} {selected.propertyId || targetProperty?.sourceLeadId ? 'Якщо вже є еталон цього об’єкта, оголошення об’єднаються в його групу.' : ''}</Alert>}
               {selected && (data?.canReplaceDraft || (step === 'canonical' && selected.propertyId && identityId(selected.propertyId) !== identityId(targetProperty))) && <FormControlLabel control={<Checkbox checked={confirmDraftMerge} onChange={event => setConfirmDraftMerge(event.target.checked)} />} label="Підтверджую приєднання початкової порожньої картки Бази. Попередня картка збережеться в архіві." />}
               {data?.duplicates?.length > 0 && <Box component="details"><Typography component="summary">Оголошення цієї групи ({data.duplicateCount})</Typography>{data.duplicates.map(item => <Typography key={item._id} variant="body2">{item.source} · {item.title}</Typography>)}</Box>}
            </>}
         </Stack>
      </DialogContent>
      {step !== 'taken' && <DialogActions sx={{ p: 2 }}>
         <Button onClick={close} disabled={busy}>Закрити</Button>
         {['not_taken', 'not_held'].includes(step) && <Button variant="contained" onClick={review} disabled={busy || !occurredAt || (step === 'not_held' && !note.trim())}>{busy ? 'Збереження…' : 'Зберегти результат'}</Button>}
         {['canonical', 'link'].includes(step) && <Button variant="contained" onClick={link} disabled={busy || !selected || (step === 'link' && data?.property && !confirmDraftMerge)}>{busy ? 'Збереження…' : 'Підтвердити прив’язку'}</Button>}
      </DialogActions>}
   </Dialog>{preview && <PropertyIdentityPreview key={`${preview.isLead ? 'lead' : 'property'}-${preview.item._id}`} {...preview} onClose={() => setPreview(null)} />}</>;
}
