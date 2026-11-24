'use client';

import { Alert, Box, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { canRespondToRequest, requestAssigneeLabel } from '@/utils/crm/callRequests.mjs';

export default function CallRequestContext({ item, actor, decision = 'complete', onChange, disabled, noAnswer, theme, fieldSx }) {
   const requests = (item?.callRequests || []).filter(request => !request.resolvedAt);
   if (!requests.length) return null;
   const eligible = requests.filter(request => canRespondToRequest(request, actor));
   return <Stack spacing={1} sx={{ p: 1.5, borderRadius: 2.5, border: `1px solid ${theme.border}` }}>
      <Typography sx={{ fontWeight: 800, fontSize: 13 }}>Запити на цей об’єкт</Typography>
      {requests.map(request => <Box key={request._id}>
         <Typography sx={{ fontSize: 12, color: theme.textSoft }}>{request.requestedByName} → {requestAssigneeLabel(request)}</Typography>
         <Typography sx={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{request.note || 'Уточнити інформацію про об’єкт'}</Typography>
      </Box>)}
      {noAnswer ? <Alert severity="info">Спроба дзвінка збережеться в комунікаціях. Запит залишиться відкритим.</Alert>
         : eligible.length ? <TextField select label="Результат для запиту" value={decision} onChange={event => onChange(event.target.value)} disabled={disabled} sx={fieldSx}>
            <MenuItem value="complete">Завершити запит</MenuItem>
            <MenuItem value="continue">Продовжити роботу</MenuItem>
         </TextField>
         : <Alert severity="info">Комунікація збережеться як опрацювання. Особистий запит завершить його виконавець.</Alert>}
   </Stack>;
}
