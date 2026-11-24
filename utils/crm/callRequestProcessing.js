import LeadProperty from '@/models/LeadProperty';
import { communicationCallOutcome } from '@/utils/crm/communicationOutcome.mjs';

// The communication stores its request snapshot, so retries cannot answer later
// requests or a request reassigned while a call was being saved.
export async function processCallRequests(communication) {
   if (communication.entityType !== 'leadProperty') return;
   const call = communication.meta?.callCenter;
   if (!call?.actorKey || !Array.isArray(call.requestContext)) return;
   const successful = communication.type === 'call'
      ? ['reached', 'callback'].includes(communicationCallOutcome(communication))
      : !!String(communication.text || '').trim();
   for (const snapshot of call.requestContext) {
      const happenedAt = new Date(communication.happenedAt);
      const fields = {
         'callRequests.$.lastCommunication': communication._id,
         'callRequests.$.lastProcessedAt': happenedAt,
      };
      if (successful && snapshot.complete) Object.assign(fields, {
         'callRequests.$.resolvedAt': communication.createdAt,
         'callRequests.$.resolvedByKey': call.actorKey,
         'callRequests.$.responseCommunication': communication._id,
      });
      await LeadProperty.updateOne({ _id: communication.entityId, callRequests: { $elemMatch: {
         _id: snapshot.id, createdAt: new Date(snapshot.version), resolvedAt: null,
         $or: [{ lastProcessedAt: null }, { lastProcessedAt: { $lte: happenedAt } }],
      } } }, { $set: fields });
   }
   await refreshCallRequestRank(communication.entityId);
}

export async function refreshCallRequestRank(id) {
   return LeadProperty.findOneAndUpdate({ _id: id }, [{ $set: {
      callPriorityRank: { $ifNull: [{ $max: { $map: {
         input: { $filter: { input: { $ifNull: ['$callRequests', []] }, as: 'r', cond: { $eq: [{ $ifNull: ['$$r.resolvedAt', null] }, null] } } },
         as: 'r', in: { $switch: { branches: [
            { case: { $eq: ['$$r.level', 'urgent'] }, then: 3 },
            { case: { $eq: ['$$r.level', 'priority'] }, then: 2 },
         ], default: 1 } },
      } } }, 0] },
   } }], { new: true });
}

export const requestCommunicationPopulation = [
   { path: 'callRequests.responseCommunication', select: 'type text happenedAt createdAt meta.callCenter.actorName meta.callCenter.outcome' },
   { path: 'callRequests.lastCommunication', select: 'type text happenedAt createdAt meta.callCenter.actorName meta.callCenter.outcome' },
];
