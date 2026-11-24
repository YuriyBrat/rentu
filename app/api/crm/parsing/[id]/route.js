import connectDB from '@/config/database';
import cloudinary from '@/config/cloudinary';
import LeadProperty from '@/models/LeadProperty';
import Property from '@/models/Property';
import { buildActivityDiff, logActivity, pickActivitySnapshot } from '@/utils/crm/activityLog';
import { attachPhoneIntel, buildPhoneIntelMap } from '@/utils/crm/phoneIntel';
import { getSessionUser } from '@/utils/getSessionUser';
import { randomUUID } from 'crypto';
import { getCallActor, callClaimConflict } from '@/utils/crm/callCenter';
import { getPhoneValidation } from '@/utils/crm/phone';
import { mutateParsingObject, assertObjectActor } from '@/utils/crm/parsingObjects';
import { canAccessRequestedLead, isTrainee, requestedLeadView } from '@/utils/crm/callRequests.mjs';
import { requestCommunicationPopulation } from '@/utils/crm/callRequestProcessing';
import { buildParsingMarketPatch } from '@/utils/crm/parsingMarket';

const STAGES = ['raw', 'processing', 'called', 'qualified', 'duplicate', 'fake', 'rejected', 'moved'];
const INSPECTION_RESERVATION_HOURS = 24;
const INSPECTION_RESERVATION_ROLES = ['owner', 'admin', 'manager', 'realtor'];

function parseDate(value) {
   if (!value) return null;
   const d = new Date(value);
   return Number.isNaN(d.getTime()) ? null : d;
}

function parseNumber(value) {
   if (value === undefined || value === null || value === '') return undefined;
   const n = Number(value);
   return Number.isNaN(n) ? undefined : n;
}

function clampRating(value) {
   const n = parseNumber(value);
   if (!Number.isFinite(n)) return undefined;
   return Math.min(Math.max(Math.round(n), 1), 5);
}

function pickEnum(value, allowed, fallback) {
   const key = String(value || '').trim();
   return allowed.includes(key) ? key : fallback;
}

function normalizeCallCenterPatch(value) {
   if (!value || typeof value !== 'object') return null;

   const patch = {};

   if (value.infoVerified !== undefined) patch.infoVerified = pickEnum(value.infoVerified, ['unchecked', 'verified', 'partial', 'mismatch', ''], 'unchecked');
   if (value.inspectionLoyalty !== undefined) patch.inspectionLoyalty = pickEnum(value.inspectionLoyalty, ['unknown', 'yes', 'maybe', 'no', ''], 'unknown');
   if (value.bottomPrice !== undefined) patch.bottomPrice = parseNumber(value.bottomPrice) ?? null;
   if (value.interestLevel !== undefined) patch.interestLevel = clampRating(value.interestLevel) ?? null;
   if (value.urgencyLevel !== undefined) patch.urgencyLevel = clampRating(value.urgencyLevel) ?? null;
   if (value.cooperationWarmth !== undefined) patch.cooperationWarmth = clampRating(value.cooperationWarmth) ?? null;
   if (value.note !== undefined) patch.note = String(value.note || '').trim();

   if (Object.keys(patch).length) {
      patch.updatedAt = parseDate(value.updatedAt) || new Date();
      patch.updatedBy = value.updatedBy || null;
   }

   return patch;
}

function applyCallCenterFields(item, body) {
   const patch = normalizeCallCenterPatch(body?.callCenter);
   if (patch) {
      item.callCenter = {
         ...(item.callCenter?.toObject ? item.callCenter.toObject() : item.callCenter || {}),
         ...patch,
      };
   }

   const hasAddress = body?.editableFields === true && body?.location_text !== undefined;
   const legacyAddress = String(body?.callCenter?.verifiedAddressText || '').trim();
   if (!hasAddress && legacyAddress) item.location_text = legacyAddress;
   if ((hasAddress || legacyAddress) && item.callCenter) item.callCenter.verifiedAddressText = undefined;
   return hasAddress || !!legacyAddress;
}

function normalizeKey(value) {
   return String(value || '').trim().toLowerCase();
}

function canDeleteParsing(sessionUser) {
   const role = sessionUser?.role || sessionUser?.user?.role || '';
   return !!sessionUser?.isFallbackAdmin || role === 'owner';
}

function isInspectionReservationActive(item, now = new Date()) {
   const expiresAt = item?.inspectionReservation?.expiresAt;
   if (!expiresAt) return false;
   const expires = new Date(expiresAt);
   return !Number.isNaN(expires.getTime()) && expires > now;
}

function canManageInspectionReservation(item, sessionUser) {
   if (!isInspectionReservationActive(item)) return true;

   const role = sessionUser?.role || sessionUser?.user?.role || '';
   if (sessionUser?.isFallbackAdmin || ['owner', 'admin'].includes(role)) return true;

   const currentEmployeeId = String(sessionUser?.employeeId || '');
   const reservedEmployeeId = String(
      item?.inspectionReservation?.reservedByEmployee?._id ||
      item?.inspectionReservation?.reservedByEmployee ||
      ''
   );

   return !!currentEmployeeId && currentEmployeeId === reservedEmployeeId;
}

async function canReserveForInspection(item) {
   if (!item || isInspectionReservationActive(item)) return false;
   if (['paused', 'inactive'].includes(item.actualityGroup)) return false;
   if (['duplicate', 'fake', 'rejected'].includes(item.stage)) return false;
   if (['raw', 'processing', 'called', 'qualified'].includes(item.stage)) return true;
   if (item.stage !== 'moved' || !item.propertyId) return false;

   const property = await Property.findById(item.propertyId)
      .select('crmStage actualityGroup')
      .lean();

   if (!property || ['paused', 'inactive'].includes(property.actualityGroup)) return false;
   return ['base', 'inspection'].includes(property.crmStage);
}

function applyEditableFields(item, body) {
   item.attrs = item.attrs && typeof item.attrs === 'object' ? item.attrs : {};

   const stringFields = [
      'source',
      'sourceId',
      'sourceUrl',
      'type_estate',
      'type_deal',
      'title',
      'location_text',
      'currency',
      'leadname',
      'email',
      'description',
   ];

   stringFields.forEach((field) => {
      if (body?.[field] !== undefined) item[field] = String(body[field] || '').trim();
   });
   if (body?.phone !== undefined) {
      const phone = getPhoneValidation(body.phone);
      item.phone = phone.isValid ? phone.normalized : String(body.phone || '').trim();
      item.attrs.phoneNormalized = phone.isValid ? phone.normalized : '';
   }

   ['rooms', 'square_tot', 'floor', 'floors', 'cost'].forEach((field) => {
      if (body?.[field] !== undefined) {
         const value = parseNumber(body[field]);
         item[field] = value === undefined ? null : value;
      }
   });

   if (body?.sourcePublishedAt !== undefined) item.attrs.sourcePublishedAt = parseDate(body.sourcePublishedAt);
   if (body?.sourceAddedAt !== undefined) item.attrs.sourceAddedAt = parseDate(body.sourceAddedAt);
   if (body?.sourceUpdatedAt !== undefined) item.attrs.sourceUpdatedAt = parseDate(body.sourceUpdatedAt);
   if (body?.sourcePriceChangedAt !== undefined) item.attrs.sourcePriceChangedAt = parseDate(body.sourcePriceChangedAt);

   if (body?.contactType !== undefined) {
      item.attrs.contactType = String(body.contactType || 'unknown').trim() || 'unknown';
      if (body.contactType === 'owner' || body.contactType === 'realtor') {
         item.reviewStatus = body.contactType;
      } else if (!['actual', 'not_actual'].includes(item.reviewStatus)) {
         item.reviewStatus = 'unknown';
      }
   }
   item.markModified?.('attrs');
}

function ensureSourceId(item) {
   if (item.sourceId) return;

   // Legacy guard for old test rows created before sourceId generation existed.
   // New rows get sourceId in POST; remove this after cleaning old LeadProperty data.
   const source = String(item.source || 'manual').trim() || 'manual';
   const url = String(item.sourceUrl || '').trim();

   item.sourceId = url
      ? `url:${normalizeKey(url)}`
      : `local:${source}:${Date.now()}:${randomUUID()}`;
}

export const GET = async (_request, { params }) => {
   try {
      const sessionUser = await getSessionUser();
      if (!sessionUser?.user) return Response.json({ error: 'Увійди в CRM.' }, { status: 401 });
      const actor = getCallActor(sessionUser);
      await connectDB();

      const item = await LeadProperty.findById(params.id)
         .populate(requestCommunicationPopulation)
         .populate('assignedToEmployee', 'name fullName surname role')
         .populate({ path: 'propertyId', select: 'title actualityGroup actualityStatus actualityNote crmStage assignee inspectedAt', populate: { path: 'assignee', select: 'name fullName surname' } })
         .populate('inspectionReservation.reservedByEmployee', 'name fullName surname role color avatarUrl')
         .populate({ path: 'duplicateOf', select: 'title source sourceUrl propertyId inspectionReview', populate: { path: 'propertyId', select: 'title crmStage assignee actualityGroup' } })
         .populate('duplicatePropertyId', 'title location_text crmStage actualityGroup')
         .lean();

      if (!item || !canAccessRequestedLead(item, actor)) return new Response('Parsed property not found', { status: 404 });
      if (isTrainee(actor)) return Response.json({ item: requestedLeadView(item, actor) });

      const phoneIntelMap = await buildPhoneIntelMap([item]);
      const [itemWithPhoneCount] = attachPhoneIntel([item], phoneIntelMap);

      return Response.json({ item: itemWithPhoneCount }, { status: 200 });
   } catch (error) {
      console.error(error);
      return new Response('Error fetching parsed property', { status: 500 });
   }
};

export const PATCH = async (request, { params }) => {
   try {
      await connectDB();

      const body = await request.json();
      const sessionUser = await getSessionUser().catch(() => null);
      if (!sessionUser?.user) return Response.json({ error: 'Увійди в CRM.' }, { status: 401 });
      const actor = getCallActor(sessionUser);
      const item = await LeadProperty.findById(params.id);

      if (!item || !canAccessRequestedLead(item, actor)) return new Response('Parsed property not found', { status: 404 });
      const beforeSnapshot = pickActivitySnapshot(item);
      const beforeStage = item.stage;
      if (callClaimConflict(item, getCallActor(sessionUser).key)) {
         return Response.json({ error: `В обробці: ${item.callQueue.ownerName || 'інший працівник'}. Дочекайся завершення.` }, { status: 409 });
      }
      if (isTrainee(actor)) {
         const allowedKeys = ['action', 'stage', 'editableFields', 'contactType', 'phone', 'leadname', 'location_text', 'callCenter', 'actualityGroup', 'marketReason', 'reviewStatus'];
         if (Object.keys(body).some(key => !allowedKeys.includes(key)) || (body.action && body.action !== 'markBase') || (body.stage && !['raw', 'fake', 'rejected'].includes(body.stage))) {
            return Response.json({ error: 'Стажеру доступне лише внесення результату контакту.' }, { status: 403 });
         }
         if (item.callQueue?.ownerKey !== actor.key || new Date(item.callQueue?.expiresAt || 0) <= new Date()) return Response.json({ error: 'Спочатку візьми оголошення в обробку.' }, { status: 409 });
         // Update only the source listing. A trainee cannot modify linked Objects,
         // duplicate groups, reservations, photos, or another employee's requests.
         const edits = Object.fromEntries(['phone', 'leadname', 'location_text', 'contactType'].filter(key => body[key] !== undefined).map(key => [key, body[key]]));
         applyEditableFields(item, edits);
         applyCallCenterFields(item, { callCenter: body.callCenter });
         if (body.stage && !item.duplicateOf && !item.propertyId) item.stage = body.stage;
         if (body.action === 'markBase') {
            const group = ['active', 'inactive', 'paused'].includes(body.actualityGroup) ? body.actualityGroup : 'active';
            Object.assign(item, buildParsingMarketPatch(group, body.marketReason, item));
            item.reviewStatus = group === 'inactive' ? 'not_actual' : 'actual';
            if (!item.duplicateOf && !item.propertyId) {
               item.stage = 'qualified'; item.baseRemovedAt = undefined; item.baseRemovedByEmployee = undefined;
            }
         }
         item.callCenter.updatedBy = actor.employeeId;
         await item.save();
         await logActivity({ entityType: 'leadProperty', entityId: item._id, action: body.action === 'markBase' ? 'moved' : 'updated', sessionUser, source: 'manual', title: item.title,
            message: 'Внесено результат контакту за призначеним запитом', before: beforeSnapshot, after: pickActivitySnapshot(item),
            meta: { propertyId: item.propertyId || null, actualityGroup: item.actualityGroup, parsingObjectAction: body.action === 'markBase' ? 'base' : undefined } });
         return Response.json({ item: requestedLeadView(item, actor) });
      }

      if (body?.action === 'reserveInspection') {
         const role = sessionUser?.role || sessionUser?.user?.role || '';
         const employeeId = sessionUser?.employeeId || null;

         if (!sessionUser?.user || !INSPECTION_RESERVATION_ROLES.includes(role)) {
            return Response.json({ error: 'inspection reservation forbidden' }, { status: 403 });
         }

         if (!(await canReserveForInspection(item))) {
            return Response.json({ error: 'record is not available for inspection reservation' }, { status: 409 });
         }

         const reservedAt = new Date();
         const expiresAt = new Date(reservedAt.getTime() + INSPECTION_RESERVATION_HOURS * 60 * 60 * 1000);

         item.inspectionReservation = {
            reservedByEmployee: employeeId,
            reservedByName: sessionUser?.user?.name || '',
            reservedByRole: role,
            reservedAt,
            expiresAt,
         };
         await item.save();

         const afterSnapshot = pickActivitySnapshot(item);
         await logActivity({
            entityType: 'leadProperty',
            entityId: item._id,
            action: 'status_changed',
            sessionUser,
            source: 'manual',
            title: item.title || item.location_text || item.sourceUrl || '',
            message: `Резерв на огляд до ${expiresAt.toLocaleString('uk-UA')}`,
            before: beforeSnapshot,
            after: afterSnapshot,
            diff: buildActivityDiff(beforeSnapshot, afterSnapshot),
            meta: {
               inspectionReservation: true,
               reservedAt,
               expiresAt,
            },
         });

         const reserved = await LeadProperty.findById(item._id)
            .populate('assignedToEmployee', 'name fullName surname role')
            .populate({ path: 'propertyId', select: 'title actualityGroup actualityStatus actualityNote crmStage assignee inspectedAt', populate: { path: 'assignee', select: 'name fullName surname' } })
            .populate('inspectionReservation.reservedByEmployee', 'name fullName surname role color avatarUrl')
            .populate({ path: 'duplicateOf', select: 'title source sourceUrl propertyId inspectionReview', populate: { path: 'propertyId', select: 'title crmStage assignee actualityGroup' } })
            .populate('duplicatePropertyId', 'title location_text crmStage actualityGroup')
            .lean();

         const phoneIntelMap = await buildPhoneIntelMap([reserved]);
         const [reservedWithPhoneCount] = attachPhoneIntel([reserved], phoneIntelMap);
         return Response.json({ item: reservedWithPhoneCount }, { status: 200 });
      }

       if (!canManageInspectionReservation(item, sessionUser)) {
         return Response.json({
            error: 'inspection reservation active',
            expiresAt: item.inspectionReservation.expiresAt,
            reservedByName: item.inspectionReservation.reservedByName || '',
         }, { status: 423 });
      }

      if (['markBase', 'moveToObjects'].includes(body?.action) || body?.duplicateOf) {
         assertObjectActor(sessionUser);
         if (!sessionUser.isFallbackAdmin && !['owner', 'admin', 'manager', 'realtor', 'callcenter'].includes(sessionUser.role)) return Response.json({ error: 'Недостатньо прав.' }, { status: 403 });
         if (['markBase', 'moveToObjects'].includes(body?.action) && item.duplicateOf) return Response.json({ error: 'Відкрий еталон цього оголошення.' }, { status: 409 });
         if (body?.editableFields === true) applyEditableFields(item, body);
         const hasAddress = applyCallCenterFields(item, body);
         ensureSourceId(item);
         await item.save();
         const result = await mutateParsingObject(item._id, body.duplicateOf
            ? { action: 'duplicate', canonicalId: body.duplicateOf, confirmDraftMerge: body.confirmDraftMerge === true }
            : { ...body, action: 'base', syncAddress: hasAddress }, sessionUser, { callCenter: true });
         const saved = await LeadProperty.findById(item._id)
            .populate({ path: 'propertyId', select: 'title actualityGroup actualityStatus actualityNote crmStage assignee inspectedAt', populate: { path: 'assignee', select: 'name fullName surname' } })
            .populate({ path: 'duplicateOf', select: 'title source sourceUrl propertyId inspectionReview', populate: { path: 'propertyId', select: 'title crmStage assignee actualityGroup' } })
            .lean();
         return Response.json({ ...result, item: saved });
      }
      if (body?.stage === 'duplicate' && !item.duplicateOf) return Response.json({ error: 'Обери еталон у парсингу.' }, { status: 400 });
      if (body?.duplicateOf !== undefined || (item.duplicateOf && body?.stage && body.stage !== 'duplicate')) return Response.json({ error: 'Зміни групи дублів виконуються через прив’язку до еталона.' }, { status: 409 });
      if (body?.duplicatePropertyId) return Response.json({ error: 'Використай дію «Прив’язати до об’єкта».' }, { status: 400 });
      if (STAGES.includes(body?.stage)) item.stage = body.stage;
      if (body?.reviewStatus !== undefined) item.reviewStatus = body.reviewStatus || '';
      if (body?.callResult !== undefined) item.callResult = String(body.callResult || '').trim();
      if (body?.reviewNote !== undefined) item.reviewNote = String(body.reviewNote || '').trim();
      if (body?.lastCallAt !== undefined) item.lastCallAt = parseDate(body.lastCallAt);
      if (body?.assignedToEmployee !== undefined) item.assignedToEmployee = body.assignedToEmployee || null;
      if (body?.duplicateOf !== undefined) item.duplicateOf = body.duplicateOf || null;
      if (body?.duplicatePropertyId !== undefined) item.duplicatePropertyId = body.duplicatePropertyId || null;
      if (body?.sourceStatus !== undefined) item.sourceStatus = String(body.sourceStatus || 'unknown').trim() || 'unknown';
      if (body?.sourceCheckedAt !== undefined) item.sourceCheckedAt = parseDate(body.sourceCheckedAt);
      if (body?.editableFields === true) applyEditableFields(item, body);
      applyCallCenterFields(item, body);

      ensureSourceId(item);
      await item.save();
      const afterSnapshot = pickActivitySnapshot(item);
      const diff = buildActivityDiff(beforeSnapshot, afterSnapshot);
      const action = beforeStage !== item.stage ? 'status_changed' : 'updated';
      await logActivity({
         entityType: 'leadProperty',
         entityId: item._id,
         action,
         sessionUser,
         source: 'manual',
         title: item.title || item.location_text || item.sourceUrl || '',
         message: action === 'status_changed'
            ? `Змінено статус парсингу: ${beforeStage || ''} -> ${item.stage || ''}`
            : 'Оновлено запис парсингу',
         before: beforeSnapshot,
         after: afterSnapshot,
         diff,
         meta: {
            editableFields: !!body?.editableFields,
            payloadAction: body?.action || '',
         },
      });

      const saved = await LeadProperty.findById(item._id)
         .populate('assignedToEmployee', 'name fullName surname role')
         .populate({ path: 'propertyId', select: 'title actualityGroup actualityStatus actualityNote crmStage assignee inspectedAt', populate: { path: 'assignee', select: 'name fullName surname' } })
         .populate('inspectionReservation.reservedByEmployee', 'name fullName surname role color avatarUrl')
         .populate({ path: 'duplicateOf', select: 'title source sourceUrl propertyId inspectionReview', populate: { path: 'propertyId', select: 'title crmStage assignee actualityGroup' } })
         .populate('duplicatePropertyId', 'title location_text crmStage actualityGroup')
         .lean();

      const phoneIntelMap = await buildPhoneIntelMap([saved]);
      const [savedWithPhoneCount] = attachPhoneIntel([saved], phoneIntelMap);

      return Response.json({ item: savedWithPhoneCount }, { status: 200 });
   } catch (error) {
      console.error(error);
      return Response.json({ error: error.status ? error.message : 'Не вдалося оновити оголошення.' }, { status: error.status || 500 });
   }
};

export const DELETE = async (_request, { params }) => {
   try {
      await connectDB();

      const sessionUser = await getSessionUser().catch(() => null);
      if (!canDeleteParsing(sessionUser)) {
         return Response.json({ error: 'delete forbidden' }, { status: 403 });
      }

      const item = await LeadProperty.findById(params.id);
      if (!item) return new Response('Parsed property not found', { status: 404 });
      if (callClaimConflict(item, getCallActor(sessionUser).key)) {
         return Response.json({ error: 'Оголошення обробляє інший працівник. Дочекайся завершення.' }, { status: 409 });
      }
      const beforeSnapshot = pickActivitySnapshot(item);

      if (await LeadProperty.exists({ duplicateOf: item._id }) || await Property.exists({ sourceLeadId: item._id })) {
         return Response.json({ error: 'Це еталон із прив’язаними оголошеннями або об’єктом. Його видалення розірве зв’язки.' }, { status: 409 });
      }
      const publicIds = (Array.isArray(item.images) ? item.images : [])
         .map((image) => image?.public_id)
         .filter(Boolean);

      for (const publicId of publicIds) {
         try {
            await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
         } catch (error) {
            console.error('Parsing image delete failed:', publicId, error);
         }
      }

      await item.deleteOne();
      await logActivity({
         entityType: 'leadProperty',
         entityId: item._id,
         action: 'deleted',
         sessionUser,
         source: 'manual',
         title: item.title || item.location_text || item.sourceUrl || '',
         message: 'Видалено запис парсингу разом із фото',
         before: beforeSnapshot,
         meta: {
            deletedImages: publicIds.length,
            source: item.source || '',
            sourceId: item.sourceId || '',
         },
      });

      return Response.json({ ok: true, deletedImages: publicIds.length }, { status: 200 });
   } catch (error) {
      console.error(error);
      return new Response('Error deleting parsed property', { status: 500 });
   }
};
