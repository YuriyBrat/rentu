'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useCRMTheme } from '@/app/(crm)/crm/context/CRMThemeContext';
import CommunicationTimeline from './CommunicationTimeline';

// Mount only when a card is opened: the list of objects never preloads its histories.
export default function ObjectCommunicationHistory({ leadId }) {
   const { theme, mode } = useCRMTheme();
   const [items, setItems] = useState([]), [total, setTotal] = useState(0);
   const [page, setPage] = useState(1), [retry, setRetry] = useState(0);
   const [loading, setLoading] = useState(true), [error, setError] = useState('');
   useEffect(() => { setItems([]); setTotal(0); setPage(1); }, [leadId]);
   useEffect(() => {
      const controller = new AbortController();
      setLoading(true); setError('');
      const params = new URLSearchParams({ entityType: 'leadProperty', entityId: String(leadId), scope: 'object', page: String(page), pageSize: '50' });
      fetch('/api/crm/communications?' + params, { signal: controller.signal, cache: 'no-store' })
         .then(async response => {
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Не вдалося завантажити комунікації.');
            if (controller.signal.aborted) return;
            setItems(previous => page === 1 ? data.items || [] : [...previous, ...(data.items || [])].filter((item, index, rows) => rows.findIndex(row => row._id === item._id) === index));
            setTotal(data.total || 0);
         })
         .catch(failure => { if (!controller.signal.aborted) setError(failure.message); })
         .finally(() => { if (!controller.signal.aborted) setLoading(false); });
      return () => controller.abort();
   }, [leadId, page, retry]);
   return <Stack spacing={1}>
      {error && !items.length ? <Typography sx={{ color: theme.text, fontWeight: 950 }}>Комунікації</Typography>
         : <CommunicationTimeline items={items} loading={loading} theme={theme} mode={mode} />}
      {error && <Alert severity="error" action={<Button color="inherit" onClick={() => setRetry(value => value + 1)}>Повторити</Button>}>{error}</Alert>}
      {!error && items.length < total && <Button disabled={loading} onClick={() => setPage(value => value + 1)} sx={{ alignSelf: 'flex-start' }}>Показати ще комунікації ({items.length} із {total})</Button>}
   </Stack>;
}
