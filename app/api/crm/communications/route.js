import connectDB from '@/config/database';
import Communication, {
   COMMUNICATION_ENTITY_TYPES,
   COMMUNICATION_TONES,
   COMMUNICATION_TYPES,
} from '@/models/Communication';
import Employee from '@/models/Employee';
import OperationEvent from '@/models/OperationEvent';
import { logActivity } from '@/utils/crm/activityLog';
import { getSessionUser } from '@/utils/getSessionUser';
import { Types } from 'mongoose';
import LeadProperty from '@/models/LeadProperty';
import { getCallActor, callClaimConflict } from '@/utils/crm/callCenter';
import Property from '@/models/Property';
import { buildPropertyAccessFilter, combineMongoFilters } from '@/utils/crm/accessControl';
import { canViewPropertyOwnerContacts, redactPropertyOwnerContactText, withPropertyOwnerContactScope } from '@/utils/crm/propertyVisibility';
import { communicationCallOutcome } from '@/utils/crm/communicationOutcome.mjs';
import { parsingCommunicationScope } from '@/utils/crm/communicationScope';
import { canAccessRequestedLead, isTrainee, requestContext } from '@/utils/crm/callRequests.mjs';
import { processCallRequests } from '@/utils/crm/callRequestProcessing';

void Employee;
void OperationEvent;

const COMMUNICATION_TYPE_LABELS = {
   call: 'Дзвінок',
   sms: 'SMS',
   messenger: 'Месенджер',
   note: 'Нотатка',
};

function objectIdOrNull(value) {
   if (!value) return null;
   return Types.ObjectId.isValid(value) ? value : null;
}

function parseDate(value) {
   if (!value) return undefined;
   const d = new Date(value);
   return Number.isNaN(d.getTime()) ? undefined : d;
}

function pick(value, options, fallback) {
   return options.includes(value) ? value : fallback;
}

function mapCommunication(item) {
   if (!item) return item;
   const meta = { ...item.meta, callCenter: { ...item.meta?.callCenter } };
   delete meta.callCenter.requestContext;

   return {
      ...item,
      meta,
      _id: item._id?.toString?.() || item._id,
      entityId: item.entityId?.toString?.() || item.entityId,
      operationEvent: item.operationEvent?._id
         ? {
            ...item.operationEvent,
            _id: item.operationEvent._id?.toString?.() || item.operationEvent._id,
         }
         : item.operationEvent,
   };
}

export const GET = async (req) => {
   try {
      await connectDB();
      const sessionUser = await withPropertyOwnerContactScope(await getSessionUser().catch(() => null));
      if (!sessionUser) return Response.json({ error: 'Unauthorized' }, { status: 401 });

      const sp = req.nextUrl.searchParams;
      const entityType = (sp.get('entityType') || '').trim();
      const entityId = (sp.get('entityId') || '').trim();
      const page = Math.max(parseInt(sp.get('page') || '1', 10), 1);
      const pageSize = Math.min(Math.max(parseInt(sp.get('pageSize') || '50', 10), 1), 100);
      const skip = (page - 1) * pageSize;

      if (!COMMUNICATION_ENTITY_TYPES.includes(entityType)) {
         return Response.json({ error: 'invalid entityType' }, { status: 400 });
      }

      if (!Types.ObjectId.isValid(entityId)) {
         return Response.json({ error: 'invalid entityId' }, { status: 400 });
      }
      const actor = getCallActor(sessionUser);
      if (isTrainee(actor)) {
         const target = entityType === 'leadProperty' ? await LeadProperty.findById(entityId).select('callRequests').lean() : null;
         if (!target || !canAccessRequestedLead(target, actor) || sp.get('scope') === 'object') return Response.json({ error: 'Оголошення не знайдено.' }, { status: 404 });
      }

      let property = null;
      if (entityType === 'property') {
         const accessFilter = await buildPropertyAccessFilter(sessionUser, { agencyCatalog: true });
         property = await Property.findOne(combineMongoFilters({ _id: new Types.ObjectId(entityId) }, accessFilter))
            .select('assignee createdByEmployee owner owners phoneKeys').lean();
         if (!property) return Response.json({ error: 'Property not found' }, { status: 404 });
      }
      const objectScope = entityType === 'leadProperty' && sp.get('scope') === 'object'
         ? await parsingCommunicationScope(entityId, sessionUser) : null;
      const filter = objectScope?.filter || { entityType, entityId };
      const total = await Communication.countDocuments(filter);
      const rawItems = await Communication.find(filter)
         .populate('responsibleEmployee', 'name fullName surname role color avatarUrl')
         .populate('createdByEmployee', 'name fullName surname role color avatarUrl')
         .populate('operationEvent', 'type occurredAt resultDescription')
         .sort({ happenedAt: -1, createdAt: -1, _id: -1 })
         .skip(skip)
         .limit(pageSize)
         .lean();

      const items = objectScope ? objectScope.redact(rawItems.map(mapCommunication)) : rawItems.map(mapCommunication);
      return Response.json({
         items: property && !canViewPropertyOwnerContacts(sessionUser, property)
            ? redactPropertyOwnerContactText(property, items) : items,
         total, page, pageSize,
      }, { status: 200 });
   } catch (error) {
      console.error(error);
      if (error.status) return Response.json({ error: error.message }, { status: error.status });
      return new Response('Error fetching communications', { status: 500 });
   }
};

export const POST = async (request) => {
   try {
      await connectDB();

      const sessionUser = await getSessionUser().catch(() => null);
      if (!sessionUser?.user) return Response.json({ error: 'Увійди в CRM.' }, { status: 401 });
      const actor = getCallActor(sessionUser);
      const body = await request.json();
      const entityType = pick(body?.entityType, COMMUNICATION_ENTITY_TYPES, '');
      const entityId = objectIdOrNull(body?.entityId);

      if (!entityType || !entityId) {
         return Response.json({ error: 'entityType and entityId required' }, { status: 400 });
      }
      let target = null;
      if (isTrainee(actor) && entityType !== 'leadProperty') return Response.json({ error: 'Недостатньо прав.' }, { status: 403 });
      if (entityType === 'leadProperty') {
         target = await LeadProperty.findById(entityId).select('callQueue callRequests').lean();
         if (!target || !canAccessRequestedLead(target, actor)) return Response.json({ error: 'Оголошення не знайдено.' }, { status: 404 });
         if (callClaimConflict(target, getCallActor(sessionUser).key)) {
            return Response.json({ error: 'Оголошення вже обробляє інший працівник.' }, { status: 409 });
         }
      }

      const sessionEmployeeId = objectIdOrNull(sessionUser?.employeeId);
      const meta = body?.meta && typeof body.meta === 'object' ? { ...body.meta } : {};
      // Keep technical call notes, but never accept identity, deduplication keys
      // or request snapshots from the browser.
      meta.callCenter = { ...(meta.callCenter || {}) };
      for (const key of ['requestId', 'actorKey', 'actorName', 'requestContext']) delete meta.callCenter[key];
      if (!['reached', 'callback', 'no_answer', 'busy', 'wrong_number'].includes(meta.callCenter.outcome)) delete meta.callCenter.outcome;
      const happenedAt = parseDate(body?.happenedAt) || new Date();
      if (+happenedAt > Date.now() + 5 * 60000) return Response.json({ error: 'Некоректний час комунікації.' }, { status: 400 });
      const outcome = communicationCallOutcome({ type: body?.type, text: body?.text, meta });
      meta.callCenter = { ...meta.callCenter, outcome, actorKey: actor.key, actorName: actor.name,
         requestContext: target ? requestContext(target, actor, happenedAt, body.requestDecision) : [],
      };
      const item = await Communication.create({
         entityType,
         entityId,
         type: pick(body?.type, COMMUNICATION_TYPES, 'note'),
         tone: pick(body?.tone, COMMUNICATION_TONES, 'info'),
         happenedAt,
         text: String(body?.text || '').trim(),
         responsibleEmployee: objectIdOrNull(body?.responsibleEmployee) || sessionEmployeeId,
         createdByEmployee: sessionEmployeeId,
         operationEvent: objectIdOrNull(body?.operationEvent),
         meta,
      });
      await processCallRequests(item);
      await logActivity({
         entityType: 'communication',
         entityId: item._id,
         action: 'communication_added',
         sessionUser,
         source: 'manual',
         title: String(body?.text || '').trim().slice(0, 120),
         message: `Додано комунікацію: ${COMMUNICATION_TYPE_LABELS[item.type] || item.type}`,
         after: {
            entityType: item.entityType,
            entityId: item.entityId?.toString?.() || item.entityId,
            type: item.type,
            tone: item.tone,
            happenedAt: item.happenedAt,
            text: item.text,
         },
         meta: {
            targetEntityType: item.entityType,
            targetEntityId: item.entityId,
            operationEvent: item.operationEvent,
            ...(item.meta || {}),
         },
      });

      const populated = await Communication.findById(item._id)
         .populate('responsibleEmployee', 'name fullName surname role color avatarUrl')
         .populate('createdByEmployee', 'name fullName surname role color avatarUrl')
         .populate('operationEvent', 'type occurredAt resultDescription')
         .lean();

      return Response.json({ item: mapCommunication(populated) }, { status: 201 });
   } catch (error) {
      console.error(error);
      return new Response('Error creating communication', { status: 500 });
   }
};
