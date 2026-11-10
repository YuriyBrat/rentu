export const REVIEW_REASONS = [
   ['not_our_format', 'Не наш формат'], ['owner_not_ready', 'Власник не готовий'],
   ['cosmic_price', 'Зависока ціна'], ['documents_risk', 'Ризики з документами'],
   ['problematic_object', 'Проблемний об’єкт'], ['problematic_owner', 'Складна співпраця'],
   ['hard_loyalty', 'Не домовилися про умови'], ['dirty_advertising', 'Проблеми з рекламою'], ['other', 'Інша причина'],
];

export const identityId = value => String(value?._id || value || '');
export const WORK_STAGES = ['rs', 'ds', 'zs'];
export const hasActiveIntake = (property, now = Date.now()) => !!property?.parsingIntake?.employee
   && new Date(property.parsingIntake.expiresAt || 0).getTime() > +now;
export function ownsParsingIntake(actor, property, now = Date.now()) {
   return ['owner', 'admin', 'manager', 'realtor'].includes(actor?.role || actor?.user?.role)
      && !property?.assignee && ['base', 'inspection'].includes(property?.crmStage)
      && hasActiveIntake(property, now)
      && !!actor?.employeeId && identityId(property.parsingIntake.employee) === identityId(actor.employeeId);
}

export function parsingDisplayStage(item, now = Date.now()) {
   if (item?.duplicateOf || item?.stage === 'duplicate') return 'duplicate';
   if (['fake', 'rejected'].includes(item?.stage)) return 'fake';
   const property = item?.propertyId;
   const group = item?.actualityGroup || property?.actualityGroup;
   if (['qualified', 'moved'].includes(item?.stage) && ['inactive', 'paused'].includes(group)) return group;
   if (WORK_STAGES.includes(property?.crmStage)) return 'objects';
   if (new Date(item?.inspectionReservation?.expiresAt || 0).getTime() > +now) return 'inspection_reserved';
   if (item?.inspectedAt || item?.inspectionReview?.result === 'not_taken' || (property?.crmStage === 'inspection' && property?.inspectedAt)) return 'inspected';
   if (['qualified', 'moved'].includes(item?.stage)) {
      return item?.callCenter?.inspectionLoyalty === 'yes' || property?.crmStage === 'inspection' ? 'inspection_ready' : 'base';
   }
   if (['processing', 'called'].includes(item?.stage)) return 'raw';
   return item?.stage === 'rejected' ? 'fake' : item?.stage || 'raw';
}

// The same precedence drives list filters and counters. `linked` is a Property lookup
// retained for working objects and historical Base links; no Property is needed for Base.
export function parsingStageExpression(now = new Date()) {
   const linkedStage = { $arrayElemAt: ['$linked.crmStage', 0] };
   const group = { $ifNull: ['$actualityGroup', { $arrayElemAt: ['$linked.actualityGroup', 0] }] };
   const confirmed = { $in: ['$stage', ['qualified', 'moved']] };
   return { $switch: { branches: [
      { case: { $or: [{ $ne: [{ $ifNull: ['$duplicateOf', null] }, null] }, { $eq: ['$stage', 'duplicate'] }] }, then: 'duplicate' },
      { case: { $in: ['$stage', ['fake', 'rejected']] }, then: 'fake' },
      { case: { $and: [confirmed, { $in: [group, ['inactive', 'paused']] }] }, then: group },
      { case: { $in: [linkedStage, WORK_STAGES] }, then: 'objects' },
      { case: { $gt: ['$inspectionReservation.expiresAt', now] }, then: 'inspection_reserved' },
      { case: { $or: [{ $ne: [{ $ifNull: ['$inspectedAt', null] }, null] }, { $eq: ['$inspectionReview.result', 'not_taken'] }, { $and: [{ $eq: [linkedStage, 'inspection'] }, { $ne: [{ $ifNull: [{ $arrayElemAt: ['$linked.inspectedAt', 0] }, null] }, null] }] }] }, then: 'inspected' },
      { case: { $and: [confirmed, { $or: [{ $eq: ['$callCenter.inspectionLoyalty', 'yes'] }, { $eq: [linkedStage, 'inspection'] }] }] }, then: 'inspection_ready' },
      { case: confirmed, then: 'base' },
      { case: { $in: ['$stage', ['raw', 'processing', 'called']] }, then: 'raw' },
      { case: { $eq: ['$stage', 'rejected'] }, then: 'fake' },
   ], default: { $ifNull: ['$stage', 'raw'] } } };
}

export function parsingPropertyData(lead) {
   return {
      title: lead.title?.trim() || lead.location_text?.trim() || 'Об’єкт з парсингу',
      type_estate: lead.type_estate || 'flat', type_deal: lead.type_deal || 'продаж',
      location_text: lead.location_text || '', location: lead.location || {},
      rooms: lead.rooms, square_tot: lead.square_tot, floor: lead.floor, floors: lead.floors,
      cost: lead.cost, currency: lead.currency || 'USD', description: lead.description || '',
      advantages: lead.advantages || [], source: lead.source || 'parsing', sourceLeadId: lead._id,
      crmStage: 'base', actualityGroup: 'active', actualityStatus: 'Актуальний. Продзвін',
      owners: lead.phone || lead.leadname || lead.email ? [{ name: lead.leadname || '', phones: lead.phone ? [lead.phone] : [], emails: lead.email ? [lead.email] : [], status: 'active', isPrimary: true }] : [],
      advertisingLinks: lead.sourceUrl ? [{ platform: ['olx', 'dimria', 'rieltor', 'facebook', 'instagram'].includes(lead.source) ? lead.source : 'other', title: lead.source || 'Джерело', url: lead.sourceUrl, status: 'active', sourceType: 'owner', note: 'Джерело з парсингу' }] : [],
      // Source photos stay on the advertisement; only the realtor's photos enter the property.
      images: [],
   };
}
