import mongoose, { Types } from 'mongoose';
import LeadProperty from '@/models/LeadProperty';
import Property from '@/models/Property';
import OperationEvent from '@/models/OperationEvent';
import Communication from '@/models/Communication';
import Employee from '@/models/Employee';
import FinanceEvent from '@/models/FinanceEvent';
import { canManageProperty, canManageEmployeeScope, isElevatedCrmUser } from '@/utils/crm/accessControl';
import { withPropertyOwnerContactScope, serializePropertyForUser } from '@/utils/crm/propertyVisibility';
import { getCallActor, callClaimConflict } from '@/utils/crm/callCenter';
import { buildParsingMarketPatch } from '@/utils/crm/parsingMarket';
import { logActivity } from '@/utils/crm/activityLog';
import { invalidateCRMQueries } from '@/utils/crm/queryCache';
import { identityId, WORK_STAGES, REVIEW_REASONS, hasActiveIntake, parsingPropertyData } from './parsingIdentity.mjs';

export function parsingObjectError(message, status = 409) { return Object.assign(new Error(message), { status }); }
const fail = (message, status) => { throw parsingObjectError(message, status); };
export function assertObjectActor(actor, write = false) {
   if (!actor?.user) fail('Увійди в CRM.', 401);
   const allowed = write ? ['owner', 'admin', 'manager', 'realtor'] : ['owner', 'admin', 'manager', 'realtor', 'trainee', 'callcenter', 'viewer'];
   if (!actor.isFallbackAdmin && !allowed.includes(actor.role)) fail('Недостатньо прав.', 403);
}
function validId(value) {
   const id = identityId(value);
   if (!Types.ObjectId.isValid(id)) fail('Некоректний ідентифікатор.', 400);
   return id;
}

export async function canonicalLead(id, session = null) {
   const visited = new Set();
   let current = validId(id);
   while (true) {
      if (visited.has(current) || visited.size >= 40) fail('Пошкоджена прив’язка дублів. Потрібна перевірка керівника.');
      visited.add(current);
      const lead = await LeadProperty.findById(current).session(session);
      if (!lead) fail('Оголошення не знайдено.', 404);
      if (!lead.duplicateOf) return lead;
      current = identityId(lead.duplicateOf);
   }
}

function assertLeadEditable(lead, actor) {
   if (callClaimConflict(lead, getCallActor(actor).key)) fail('Оголошення зараз обробляє інший працівник.');
   if (hasActiveIntake(lead) && identityId(lead.parsingIntake.employee) !== identityId(actor.employeeId) && !isElevatedCrmUser(actor)) fail('Інший рієлтор зараз заповнює картку об’єкта.');
   if (new Date(lead.inspectionReservation?.expiresAt || 0) > new Date()
      && !isElevatedCrmUser(actor)
      && identityId(lead.inspectionReservation.reservedByEmployee) !== identityId(actor.employeeId)) {
      fail('Огляд зарезервовано іншим рієлтором.', 423);
   }
}
async function assertPropertyEditable(property, actor, allowAvailable = false) {
   if (!property) return;
   if (hasActiveIntake(property) && !isElevatedCrmUser(actor) && identityId(property.parsingIntake.employee) !== identityId(actor.employeeId)) fail('Інший рієлтор зараз заповнює картку об’єкта.');
   if (allowAvailable && !property.assignee && ['base', 'inspection'].includes(property.crmStage)) return;
   if (!await canManageProperty(actor, property)) fail('Немає прав змінювати цей об’єкт.', 403);
}
async function propertyFor(lead, session) {
   if (lead.propertyId) {
      const property = await Property.findById(lead.propertyId).session(session);
      if (!property) fail('Пов’язана картка об’єкта не знайдена. Потрібно відновити прив’язку.');
      if (property.sourceLeadId && identityId(await canonicalLead(property.sourceLeadId, session)) !== identityId(lead)) fail('Картка вже має інший еталон. Потрібна перевірка прив’язки.');
      return property;
   }
   const existing = await Property.find({ sourceLeadId: lead._id }).limit(2).session(session);
   if (existing.length > 1) fail('До запису вже є кілька карток. Потрібна перевірка керівника.');
   return existing[0] || null;
}

async function isReplaceableBaseDraft(property, session = null) {
   return !!property && property.crmStage === 'base' && !property.assignee && !hasActiveIntake(property)
      && !property.images?.length && !property.shareLinks?.length
      && !await OperationEvent.exists({ property: property._id }).session(session)
      && !await FinanceEvent.exists({ property: property._id }).session(session);
}

async function retireBaseDraft(property, target, actor, session, confirmed) {
   if (!confirmed) fail('Є початкова картка в Базі. Підтвердь її приєднання до обраного об’єкта.');
   if (!await isReplaceableBaseDraft(property, session)) fail('Ця картка вже має роботу, фото або події. Об’єднання потребує окремої перевірки.');
   await assertPropertyEditable(property, actor, true);
   if (hasActiveIntake(property)) fail('Спочатку заверши заповнення картки.');
   property.crmStage = 'archived'; property.isPublic = false;
   property.mergedIntoProperty = target._id; property.sourceLeadId = undefined;
   await property.save({ session });
   await Communication.updateMany({ entityType: 'property', entityId: property._id }, { $set: { entityId: target._id } }, { session });
}

async function mergeRoots(source, target, actor, session, confirmed = false) {
   if (identityId(source) === identityId(target)) return target;
   assertLeadEditable(source, actor); assertLeadEditable(target, actor);
   if (hasActiveIntake(source) || hasActiveIntake(target)) fail('Спочатку заверши внесення об’єкта, потім об’єднуй оголошення.');
   if (['fake', 'rejected'].includes(target.stage)) fail('Фейк не може бути еталоном.', 400);
   let sourceProperty = await propertyFor(source, session);
   const targetProperty = await propertyFor(target, session);
   if (sourceProperty && targetProperty && identityId(sourceProperty) !== identityId(targetProperty)) {
      await retireBaseDraft(sourceProperty, targetProperty, actor, session, confirmed);
      sourceProperty = null;
   }
   for (const property of [sourceProperty, targetProperty].filter(Boolean)) {
      await assertPropertyEditable(property, actor, true);
      if (hasActiveIntake(property)) fail('Спочатку заверши заповнення об’єкта, потім об’єднуй оголошення.');
   }
   const property = targetProperty || sourceProperty;
   if (property) {
      target.propertyId = property._id; target.stage = 'moved';
      Object.assign(target, buildParsingMarketPatch(property.actualityGroup || 'active', undefined, property));
      property.sourceLeadId = target._id;
      await property.save({ session });
   } else if (['raw', 'processing', 'called'].includes(target.stage) && ['qualified', 'moved'].includes(source.stage)) target.stage = 'qualified';
   if (source.inspectionReview?.result && (!target.inspectionReview?.result || new Date(source.inspectionReview.occurredAt) > new Date(target.inspectionReview.occurredAt))) target.inspectionReview = source.inspectionReview.toObject();
   if (source.inspectedAt && (!target.inspectedAt || source.inspectedAt > target.inspectedAt)) target.inspectedAt = source.inspectedAt;
   if (new Date(source.inspectionReservation?.expiresAt || 0) > new Date() && new Date(target.inspectionReservation?.expiresAt || 0) <= new Date()) target.inspectionReservation = source.inspectionReservation.toObject();
   if (source.callCenter?.inspectionLoyalty === 'yes' && (!target.callCenter?.inspectionLoyalty || target.callCenter.inspectionLoyalty === 'unknown')) target.callCenter = source.callCenter.toObject();
   // Flatten the group: no duplicate-of-duplicate chains, and preserve all original records/history.
   await LeadProperty.updateMany({ duplicateOf: source._id }, { $set: { duplicateOf: target._id, stage: 'duplicate' }, $unset: { propertyId: '', duplicatePropertyId: '' } }, { session });
   source.duplicateOf = target._id; source.stage = 'duplicate'; source.propertyId = undefined;
   source.duplicatePropertyId = undefined; source.inspectionReservation = undefined;
   await source.save({ session }); await target.save({ session });
   return target;
}

async function bindProperty(lead, property, actor, session, confirmed) {
   await assertPropertyEditable(property, actor);
   assertLeadEditable(lead, actor);
   if (hasActiveIntake(lead)) fail('Спочатку заверши або закрий форму внесення об’єкта.');
   const current = await propertyFor(lead, session);
   if (current && identityId(current) === identityId(property)) fail('Оголошення вже пов’язане з цією карткою об’єкта.');
   if (current && identityId(current) !== identityId(property)) {
      await retireBaseDraft(current, property, actor, session, confirmed);
      lead.propertyId = undefined;
   }
   if (property.sourceLeadId && identityId(property.sourceLeadId) !== identityId(lead)) {
      lead = await mergeRoots(lead, await canonicalLead(property.sourceLeadId, session), actor, session, confirmed);
   }
   lead.propertyId = property._id; lead.stage = 'moved'; lead.duplicateOf = undefined; lead.duplicatePropertyId = undefined;
   Object.assign(lead, buildParsingMarketPatch(property.actualityGroup || 'active', undefined, property));
   property.sourceLeadId = lead._id;
   await property.save({ session }); await lead.save({ session });
   return lead;
}

function assertIntake(lead, actor, submissionId) {
   if (!hasActiveIntake(lead) || lead.parsingIntake.submissionId !== submissionId
      || (!isElevatedCrmUser(actor) && identityId(lead.parsingIntake.employee) !== identityId(actor.employeeId))) fail('Сеанс заповнення завершився. Повтори збереження форми.');
}
export async function getParsingIntake(id, actor, submissionId) {
   assertObjectActor(actor, true);
   const lead = await canonicalLead(id);
   assertLeadEditable(lead, actor); assertIntake(lead, actor, submissionId);
   return lead.parsingIntake.toObject();
}

function intakePropertyFields(payload = {}) {
   const keys = ['title', 'type_estate', 'type_deal', 'location_text', 'location', 'rooms', 'square_tot', 'square_liv', 'square_kit', 'square_area', 'square_use', 'area_unit', 'floor', 'floors', 'type_building', 'type_walls', 'balconies', 'height_wall', 'type_using', 'type_commerce', 'type_house', 'purpose_area', 'cost', 'currency', 'description', 'advantages', 'disadvantages', 'owners', 'rentOptions', 'statusRent', 'source', 'businessScore', 'strategyApprovedBy', 'strategyApprovedAt'];
   const fields = Object.fromEntries(keys.filter(key => payload[key] !== undefined).map(key => [key, payload[key]]));
   if ('strategyApprovedBy' in fields) fields.strategyApprovedBy = fields.strategyApprovedBy || null;
   if ('strategyApprovedAt' in fields) fields.strategyApprovedAt = fields.strategyApprovedAt || null;
   if (fields.rentOptions) {
      fields.rentOptions = { ...fields.rentOptions, availableFrom: fields.rentOptions.availableFrom || null, lastActualizedAt: fields.rentOptions.lastActualizedAt || null };
      if (fields.rentOptions.rentStory) fields.rentOptions.rentStory = { ...fields.rentOptions.rentStory, rentedAt: fields.rentOptions.rentStory.rentedAt || null, rentedByEmployee: fields.rentOptions.rentStory.rentedByEmployee || null };
      fields.rentOptions.rentHistory = (fields.rentOptions.rentHistory || []).map(row => ({ ...row, rentedAt: row.rentedAt || null, movedOutAt: row.movedOutAt || null, rentedByEmployee: row.rentedByEmployee || null }));
   }
   return fields;
}

// Keep source details useful for identification while applying the linked property's contact hierarchy.
export function parsingCandidateForUser(actor, lead, property = null) {
   const raw = lead.toObject ? lead.toObject() : lead;
   const snapshot = {
      ...parsingPropertyData(raw), _id: raw._id, crmStage: property?.crmStage,
      sourceUrl: raw.sourceUrl, sourceId: raw.sourceId, reamakId: raw.reamakId, stage: raw.stage,
      images: raw.images || [], createdAt: raw.createdAt, updatedAt: raw.updatedAt,
      actualityGroup: raw.actualityGroup, actualityStatus: raw.actualityStatus, actualityNote: raw.actualityNote,
      inspectionReview: raw.inspectionReview, inspectionReservation: raw.inspectionReservation,
      inspectedAt: raw.inspectedAt,
   };
   if (!property) return { ...snapshot, ownerContactsHidden: false };
   const linked = property.toObject ? property.toObject() : property;
   return serializePropertyForUser(actor, { ...snapshot, assignee: linked.assignee, createdByEmployee: linked.createdByEmployee, owner: linked.owner });
}

export async function getParsingObject(id, actor) {
   assertObjectActor(actor);
   const lead = await canonicalLead(id);
   const property = await propertyFor(lead, null);
   if (property?.assignee) await property.populate('assignee', 'name fullName surname');
   const scoped = await withPropertyOwnerContactScope(actor);
   const canReview = ['owner', 'admin', 'manager', 'realtor'].includes(actor.role) && (!property || (!property.assignee && ['base', 'inspection'].includes(property.crmStage)) || await canManageProperty(actor, property));
   const raw = lead.toObject();
   return {
      canonical: parsingCandidateForUser(scoped, raw, property),
      property: property ? serializePropertyForUser(scoped, property) : null,
      initialData: property ? serializePropertyForUser(scoped, property) : parsingPropertyData(raw),
      duplicateCount: await LeadProperty.countDocuments({ duplicateOf: lead._id }), canReview,
      canReplaceDraft: canReview && await isReplaceableBaseDraft(property),
      duplicates: await LeadProperty.find({ duplicateOf: lead._id }).select('title source sourceUrl').limit(50).lean(),
   };
}

export async function mutateParsingObject(id, body, actor, { callCenter = false, uploadedImages = null } = {}) {
   assertObjectActor(actor, !callCenter);
   if (callCenter && !['owner', 'admin', 'manager', 'realtor', 'callcenter'].includes(actor.role)) fail('Недостатньо прав.', 403);
   const action = body.action;
   const session = await mongoose.startSession();
   let response, audit;
   try {
      await session.withTransaction(async () => {
         response = undefined; audit = undefined;
         let lead = await canonicalLead(id, session);
         const before = { propertyId: lead.propertyId || null, stage: lead.stage, baseRemovedAt: lead.baseRemovedAt || null };
         if (action === 'remove-base' && !isElevatedCrmUser(actor)) fail('Прибирати записи з Бази можуть лише власник та адміністратор.', 403);
         assertLeadEditable(lead, actor);
         if (action === 'remove-base') {
            lead.baseRemovedAt = new Date();
            lead.baseRemovedByEmployee = actor.employeeId || null;
            await lead.save({ session });
         } else if (action === 'duplicate') {
            if (identityId(lead) !== validId(id)) fail('Обране оголошення вже є дублем. Працюй із його еталоном.');
            const target = await canonicalLead(body.canonicalId, session);
            if (identityId(lead) === identityId(target)) fail('Не можна прив’язати оголошення до самого себе.', 400);
            lead = await mergeRoots(lead, target, actor, session, body.confirmDraftMerge === true);
         } else if (action === 'link') {
            const property = await Property.findById(validId(body.propertyId)).session(session);
            if (!property) fail('Об’єкт не знайдено.', 404);
            lead = await bindProperty(lead, property, actor, session, body.confirmDraftMerge === true);
         } else if (action === 'base') {
            lead.baseRemovedAt = undefined;
            lead.baseRemovedByEmployee = undefined;
            const property = await propertyFor(lead, session);
            const group = ['active', 'paused', 'inactive'].includes(body.actualityGroup) ? body.actualityGroup : 'active';
            Object.assign(lead, buildParsingMarketPatch(group, body.marketReason, lead.actualityGroup ? lead : property || {}, body.actualityNote));
            if (!property) lead.stage = 'qualified';
            // Operators may update market availability but never overwrite a realtor's workflow.
            if (property && group !== property.actualityGroup) {
               if (!callCenter || actor.role !== 'callcenter') await assertPropertyEditable(property, actor);
               Object.assign(property, buildParsingMarketPatch(group, body.marketReason, property, body.actualityNote));
               await property.save({ session });
            }
            if (group !== 'active') lead.inspectionReservation = undefined;
            lead.reviewStatus = group === 'inactive' ? 'not_actual' : 'actual';
            await lead.save({ session });
         } else if (action === 'cancel') {
            if (lead.parsingIntake?.submissionId === body.submissionId) {
               if (!isElevatedCrmUser(actor) && identityId(lead.parsingIntake.employee) !== identityId(actor.employeeId)) fail('Немає прав закрити цю форму.', 403);
               lead.parsingIntake = undefined;
               await lead.save({ session });
            }
         } else if (action === 'attach-images' && uploadedImages) {
            assertIntake(lead, actor, body.submissionId);
            const images = new Map((lead.parsingIntake.images || []).map(image => [image.public_id, image]));
            for (const image of uploadedImages) images.set(image.public_id, image);
            lead.parsingIntake.images = [...images.values()];
            await lead.save({ session });
            response = { images: uploadedImages }; return;
         } else if (action === 'prepare' || action === 'review') {
            if (['duplicate', 'fake', 'rejected'].includes(lead.stage)) fail('Спочатку підтвердь, що оголошення є актуальним еталоном.');
            const submissionId = String(body.submissionId || '');
            if (!/^[a-zA-Z0-9-]{16,80}$/.test(submissionId)) fail('Некоректний ідентифікатор огляду.', 400);
            const existingEvent = await OperationEvent.findOne({ 'review.submissionId': submissionId }).session(session);
            const existingNote = await Communication.findOne({ 'meta.parsingReview.submissionId': submissionId }).session(session);
            if (existingEvent || existingNote) {
               const completedLeadId = existingEvent?.review?.sourceLeadId || existingNote?.entityId;
               const completedRoot = await canonicalLead(completedLeadId, session);
               if (identityId(completedRoot) !== identityId(lead)) fail('Цей запит уже використано для іншого об’єкта.');
               response = { ok: true, completed: true, canonicalId: lead._id, propertyId: lead.propertyId || null };
               return;
            }
            let property = await propertyFor(lead, session);
            await assertPropertyEditable(property, actor, true);
            if (property && (WORK_STAGES.includes(property.crmStage) || property.assignee)) fail('Об’єкт уже взято в роботу. Відкрий його картку.');
            if (['inactive', 'paused'].includes(lead.actualityGroup || property?.actualityGroup)) fail('Спочатку підтвердь актуальність об’єкта.');
            if (action === 'prepare') {
               if (!actor.employeeId && !isElevatedCrmUser(actor)) fail('Потрібен профіль працівника.', 403);
               if (hasActiveIntake(lead) && lead.parsingIntake.submissionId !== submissionId) fail('Цю картку вже відкрито для заповнення. Заверши попередню форму.');
               const intakeEmployee = validId(actor.employeeId || body.assignee);
               if (!await Employee.exists({ _id: intakeEmployee, isActive: { $ne: false } }).session(session)) fail('Обери відповідального працівника.', 400);
               const previous = lead.parsingIntake?.submissionId === submissionId ? lead.parsingIntake.toObject() : {};
               lead.parsingIntake = { ...previous, employee: intakeEmployee, submissionId, expiresAt: new Date(Date.now() + 60 * 60000), propertyId: property?._id || previous.propertyId || new Types.ObjectId() };
               await lead.save({ session });
               response = { ok: true, canonicalId: lead._id, propertyId: lead.parsingIntake.propertyId };
               return;
            }
            const result = body.result;
            if (!['taken', 'not_taken', 'not_held'].includes(result)) fail('Обери результат огляду.', 400);
            const occurredAt = new Date(body.occurredAt || Date.now());
            if (!Number.isFinite(+occurredAt) || +occurredAt > Date.now() + 5 * 60000) fail('Перевір дату огляду.', 400);
            const note = String(body.note || '').trim().slice(0, 4000), reason = String(body.reason || 'other');
            if (result === 'not_taken' && !REVIEW_REASONS.some(([key]) => key === reason)) fail('Обери причину.', 400);
            if (result === 'not_held' && !note) fail('Вкажи причину, чому огляд не відбувся.', 400);
            if (result === 'taken') {
               assertIntake(lead, actor, submissionId);
               const fields = intakePropertyFields(body.propertyData);
               const scoped = await withPropertyOwnerContactScope(actor);
               if (property && serializePropertyForUser(scoped, property).ownerContactsHidden) delete fields.owners;
               const allowedImages = new Map([...(property?.images || []), ...(lead.parsingIntake.images || [])].map(image => [image.public_id || image.url, image.toObject ? image.toObject() : image]));
               const images = (body.propertyData?.images || []).map((image, index) => {
                  const original = allowedImages.get(image.public_id || image.url);
                  if (!original) fail('Фото не належить цій формі внесення. Завантаж його повторно.', 400);
                  return { ...original, isMain: !!image.isMain, sortOrder: index };
               });
               if (!property) property = new Property({ ...parsingPropertyData(lead), _id: lead.parsingIntake.propertyId, createdByEmployee: actor.employeeId || null });
               Object.assign(property, fields); property.images = images;
               const assignee = validId(body.assignee || actor.employeeId);
               if (!await canManageEmployeeScope(actor, [assignee])) fail('Обери себе або працівника своєї команди.', 403);
               if (!await Employee.exists({ _id: assignee, isActive: { $ne: false } }).session(session)) fail('Відповідального не знайдено.', 400);
               property.assignee = assignee; property.crmStage = 'rs'; property.actualityStatus = 'Актуальний. Оглянутий! В роботі';
               property.isPublic = body.isPublic === true; property.actualityGroup = 'active';
               property.originAction = { kind: 'review', occurredAt, note };
               property.sourceLeadId = lead._id;
               lead.propertyId = property._id; lead.stage = 'moved'; lead.duplicatePropertyId = undefined;
               lead.actualityGroup = 'active'; lead.actualityStatus = property.actualityStatus; lead.reviewStatus = 'actual';
            } else if (result === 'not_taken') {
               if (!property) lead.stage = 'qualified';
               lead.actualityGroup = 'active'; lead.actualityStatus = 'Актуальний. Оглянутий! Не в роботі'; lead.reviewStatus = 'actual';
            }
            if (result !== 'not_held') {
               lead.inspectedAt = occurredAt;
               if (result === 'taken') {
                  property.inspectedAt = occurredAt; property.parsingIntake = undefined;
                  try { await property.validate(); } catch { fail('Перевір заповнення полів картки об’єкта.', 400); }
                  await property.save({ session });
               }
               await OperationEvent.create([{
                  type: 'review', property: result === 'taken' ? property._id : null, occurredAt, responsibleEmployee: actor.employeeId || null,
                  financialProduct: property?.businessScore?.finance ? (property.businessScore.finance === 5 ? 'OO' : 'OP') : '',
                  createdByEmployee: actor.employeeId || null, objectRealtorEmployee: actor.employeeId || null,
                  resultObject: result === 'taken' ? 'new_object' : 'none', buyerRealtorKind: 'none', resultDescription: note || REVIEW_REASONS.find(([key]) => key === reason)?.[1] || 'Огляд',
                  review: { result: result === 'taken' ? 'new_object' : 'not_taken', objectResult: reason, source: 'parsing', sourceLabel: 'Огляд із парсингу', reason: result === 'not_taken' ? reason : '', note, linkedPropertyStatus: result === 'taken' ? property.actualityStatus : lead.actualityStatus, submissionId, sourceLeadId: lead._id },
               }], { session });
            } else {
               await Communication.create([{ entityType: 'leadProperty', entityId: lead._id, type: 'note', text: `Огляд не відбувся: ${note}`, happenedAt: occurredAt, createdByEmployee: actor.employeeId || null, meta: { parsingReview: { submissionId, result } } }], { session });
            }
            lead.inspectionReservation = undefined;
            lead.parsingIntake = undefined;
            lead.inspectionReview = { result, occurredAt, employee: actor.employeeId || null, employeeName: actor.user.name || '', reason: result === 'not_taken' ? reason : '', note, submissionId };
            if (lead.callQueue?.ownerKey === getCallActor(actor).key) { lead.callQueue.ownerKey = ''; lead.callQueue.ownerName = ''; lead.callQueue.expiresAt = new Date(); }
            await lead.save({ session });
         } else fail('Невідома дія.', 400);
         response = { ok: true, canonicalId: lead._id, propertyId: lead.propertyId || null };
         audit = { entityType: 'leadProperty', entityId: lead._id, action: action === 'base' ? 'moved' : 'updated', sessionUser: actor, source: 'manual', title: lead.title, before,
            after: { stage: lead.stage, propertyId: lead.propertyId || null, inspectionReview: lead.inspectionReview, baseRemovedAt: lead.baseRemovedAt || null },
            message: { duplicate: 'Оголошення прив’язано до еталона', link: 'Еталон пов’язано з карткою об’єкта', base: 'Оновлено статус оголошення в Базі', 'remove-base': 'Прибрано зі сторінки База; запис парсингу та історію збережено', review: 'Збережено результат огляду' }[action],
            meta: { propertyId: lead.propertyId || null, actualityGroup: body.actualityGroup || 'active', parsingObjectAction: action } };
      });
   } finally { await session.endSession(); }
   invalidateCRMQueries('parsing-stats:');
   if (audit) await logActivity(audit);
   return response;
}
