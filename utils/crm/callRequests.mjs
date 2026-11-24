// Shared request policy. Identity always comes from the authenticated session.
export const isTrainee = actor => actor?.role === 'trainee';
export const requestAssigneeLabel = request => request?.assignedToKey
   ? request.assignedToName || 'Призначений працівник'
   : 'Загальний запит';
export const assignedRequestFilter = actor => ({ callRequests: { $elemMatch: { assignedToKey: actor.key } } });
export const availableRequestFilter = actor => ({ callRequests: { $elemMatch: {
   resolvedAt: null,
   ...(isTrainee(actor) ? { assignedToKey: actor.key } : { assignedToKey: { $in: [actor.key, '', null] } }),
} } });

export function canRespondToRequest(request, actor) {
   return !request.resolvedAt && (request.assignedToKey
      ? request.assignedToKey === actor?.key
      : !!actor?.key && !isTrainee(actor));
}

export function canAccessRequestedLead(item, actor) {
   return !isTrainee(actor) || !!item?.callRequests?.some(request => request.assignedToKey === actor.key);
}

export function requestContext(item, actor, happenedAt, decision = 'complete') {
   const time = +new Date(happenedAt);
   // datetime-local records seconds; tolerate only its missing milliseconds.
   return (item?.callRequests || []).filter(request => !request.resolvedAt && +new Date(request.createdAt) <= time + 999).map(request => ({
      id: String(request._id), version: new Date(request.createdAt).toISOString(),
      complete: decision !== 'continue' && canRespondToRequest(request, actor),
   }));
}

// Rank is computed per viewer, before pagination: personal, general, other ads.
export function requestOrderStage(actor) {
   const open = { $filter: { input: { $ifNull: ['$callRequests', []] }, as: 'r', cond: {
      $eq: [{ $ifNull: ['$$r.resolvedAt', null] }, null],
   } } };
   const any = condition => ({ $anyElementTrue: { $map: { input: open, as: 'r', in: condition } } });
   return { $set: { requestOrder: { $switch: { branches: [
      { case: any({ $eq: ['$$r.assignedToKey', { $literal: actor.key }] }), then: 2 },
      ...(!isTrainee(actor) ? [{ case: any({ $eq: [{ $ifNull: ['$$r.assignedToKey', ''] }, ''] }), then: 1 }] : []),
   ], default: 0 } } } };
}

export function requestedLeadView(item, actor) {
   const raw = item?.toObject ? item.toObject() : { ...item };
   if (!isTrainee(actor)) return raw;
   // No linked CRM objects, intake drafts, or cross-listing phone intelligence.
   for (const key of ['parsingIntake', 'propertyId', 'duplicatePropertyId', 'duplicateOf', 'phoneIntel', 'raw', 'inspectionReview']) delete raw[key];
   raw.callRequests = (raw.callRequests || []).filter(request => request.assignedToKey === actor.key);
   return raw;
}

export function traineeRouteAllowed(pathname, method) {
   if (!pathname.startsWith('/api/crm/')) return pathname === '/crm/call-center';
   if (method === 'GET' && ['/api/crm/me', '/api/crm/call-center', '/api/crm/parsing', '/api/crm/communications'].includes(pathname)) return true;
   if (pathname === '/api/crm/communications' && method === 'POST') return true;
   if (/^\/api\/crm\/parsing\/[a-f\d]{24}$/i.test(pathname)) return ['GET', 'PATCH'].includes(method);
   return method === 'POST' && /^\/api\/crm\/parsing\/[a-f\d]{24}\/workflow$/i.test(pathname);
}
