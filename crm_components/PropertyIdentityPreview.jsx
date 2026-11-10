'use client';

import { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { useCRMTheme } from '@/app/(crm)/crm/context/CRMThemeContext';
import ObjectCommunicationHistory from '@/crm_components/communications/ObjectCommunicationHistory';

export function propertyStageLabel(item, isLead = false) {
   if (isLead) return ({ raw: 'Нове оголошення', processing: 'В обробці', called: 'Продзвонено', qualified: 'База', moved: 'Пов’язане з карткою', duplicate: 'Дубль' })[item?.stage] || 'Оголошення';
   return ({ base: 'База · Початкова картка', inspection: item?.inspectedAt ? 'Оглянутий · Вільний' : 'Очікує огляд', rs: 'РС · У роботі', ds: 'ДС · У роботі', zs: 'ЗС · У роботі', archived: 'Архів' })[item?.crmStage] || 'Картка об’єкта';
}

export function PropertyIdentityDetails({ item, isLead = false, showId = false }) {
   const { theme } = useCRMTheme();
   if (!item) return null;
   const address = item.location_text || [item.location?.city, item.location?.street, item.location?.number].filter(Boolean).join(', ');
   const specs = [item.rooms && `${item.rooms} кімн.`, item.square_tot && `${item.square_tot} м²`, item.floor != null && `${item.floor}${item.floors ? `/${item.floors}` : ''} пов.`].filter(Boolean);
   const owners = (item.owners || []).filter(owner => owner.status !== 'inactive' && owner.status !== 'previous');
   const responsible = item.assignee?.fullName || [item.assignee?.name, item.assignee?.surname].filter(Boolean).join(' ');
   return <Stack spacing={0.75} sx={{ color: theme.text, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography variant="body2" sx={{ color: theme.textSoft }}>{address || 'Адресу ще не вказано'}</Typography>
      <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
         {!!item.cost && <Chip size="small" label={`${Number(item.cost).toLocaleString('uk-UA')} ${item.currency || 'USD'}`} sx={{ color: theme.text, bgcolor: theme.hover }} />}
         {specs.map(text => <Chip key={text} size="small" label={text} sx={{ color: theme.text, bgcolor: theme.hover }} />)}
      </Stack>
      <Typography variant="caption" sx={{ color: theme.textSoft }}>{[({ flat: 'Квартира', house: 'Будинок', land: 'Ділянка', commerce: 'Комерція' })[item.type_estate] || item.type_estate, item.type_deal, propertyStageLabel(item, isLead), isLead && item.source, responsible && `Відповідальний: ${responsible}`].filter(Boolean).join(' · ')}</Typography>
      {item.ownerContactsHidden ? <Typography variant="body2" sx={{ color: theme.textSoft }}>Контакти власників приховані відповідно до прав доступу.</Typography>
         : owners.length ? owners.map((owner, index) => <Box key={index} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <Typography variant="body2">{owner.name || 'Власник'}:</Typography>
            {(owner.phones || []).map(phone => <Typography key={phone} component="a" href={`tel:${String(phone).replace(/[^+\d]/g, '')}`} variant="body2" sx={{ color: theme.text, textDecorationColor: theme.border }}>{phone}</Typography>)}
            {!owner.phones?.length && <Typography variant="body2" sx={{ color: theme.textSoft }}>телефон не вказано</Typography>}
         </Box>) : <Typography variant="body2" sx={{ color: theme.textSoft }}>Контакти власників ще не додано.</Typography>}
      {showId && <Typography variant="caption" sx={{ color: theme.textSoft }}>ID: {String(item._id)}{item.reamakId ? ` · Reamak: ${item.reamakId}` : ''}</Typography>}
   </Stack>;
}

// Read-only nested dialog: closing it restores the selection and form underneath.
export default function PropertyIdentityPreview({ item, isLead = false, showCommunications = false, onClose }) {
   const { theme } = useCRMTheme();
   const [full, setFull] = useState(null), [error, setError] = useState('');
   useEffect(() => {
      const controller = new AbortController();
      async function load() {
         try {
            const response = await fetch(isLead ? `/api/crm/parsing/${item._id}/object` : `/api/crm/properties/${item._id}`, { signal: controller.signal, cache: 'no-store' });
            if (!response.ok) throw new Error('Не вдалося завантажити картку для перегляду.');
            const result = await response.json();
            if (!controller.signal.aborted) setFull(isLead ? result.canonical : result.item);
         } catch (failure) { if (!controller.signal.aborted) setError(failure.message); }
      }
      load(); return () => controller.abort();
   }, [item._id, isLead]);
   const current = full || item;
   const images = (full?.images || []).filter(image => !image.isHidden).slice().sort((a, b) => Number(!!b.isMain) - Number(!!a.isMain) || (a.sortOrder || 0) - (b.sortOrder || 0));
   return <Dialog open onClose={onClose} fullWidth maxWidth="md" PaperProps={{ sx: { bgcolor: theme.bgPanel, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 3, m: { xs: 1, sm: 3 }, width: { xs: 'calc(100% - 16px)', sm: '100%' } } }}>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>Перегляд {isLead ? 'оголошення' : 'картки об’єкта'}<IconButton aria-label="Закрити прев’ю" onClick={onClose} sx={{ color: theme.text }}><CloseRoundedIcon /></IconButton></DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
         <Typography variant="h6">{current.title || 'Без назви'}</Typography>
         <PropertyIdentityDetails item={current} isLead={isLead} showId />
         {!full && !error && <CircularProgress size={24} aria-label="Завантаження прев’ю" />}
         {error && <Alert severity="error">{error}</Alert>}
         {!!images.length && <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
            {images.map((image, index) => <Box key={image.public_id || index} component="img" loading="lazy" src={image.variants?.card || image.variants?.preview || image.url || image.processedUrl || image.brandedUrl} alt={`Фото об’єкта ${index + 1}`} sx={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 2 }} />)}
         </Box>}
         {full && !images.length && <Typography variant="body2" sx={{ color: theme.textSoft }}>Фото ще не додано.</Typography>}
         {full?.description && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{full.description}</Typography>}
         {current.sourceUrl && <Button component="a" href={current.sourceUrl} target="_blank" rel="noopener noreferrer" sx={{ alignSelf: 'flex-start' }}>Відкрити оригінал оголошення</Button>}
         {full?.advertisingLinks?.filter(link => link.url).map((link, index) => <Typography key={index} component="a" href={link.url} target="_blank" rel="noopener noreferrer" variant="body2" sx={{ color: theme.text }}>{link.title || link.platform || 'Оголошення'}</Typography>)}
         {showCommunications && isLead && <ObjectCommunicationHistory key={String(item._id)} leadId={item._id} />}
      </Stack></DialogContent>
      <DialogActions sx={{ p: 2 }}><Button onClick={onClose}>{showCommunications ? 'Закрити' : 'Повернутися до прив’язки'}</Button></DialogActions>
   </Dialog>;
}
