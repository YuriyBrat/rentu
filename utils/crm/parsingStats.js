import LeadProperty from '@/models/LeadProperty';
import Property from '@/models/Property';
import { cachedCRMQuery } from '@/utils/crm/queryCache';
import { parsingStageExpression } from './parsingIdentity.mjs';
import { retryCallQueueStages } from './communicationOutcome.mjs';

export const parsingPropertyLookup = () => ({ $lookup: { from: Property.collection.name, localField: 'propertyId', foreignField: '_id', pipeline: [{ $project: { crmStage: 1, actualityGroup: 1, inspectedAt: 1 } }], as: 'linked' } });

export function getParsingStats(filter, now = new Date(), { retryOnly = false } = {}) {
   const key = `parsing-stats:${Math.floor(+now / 5000)}:${retryOnly}:${JSON.stringify(filter)}`;
   return cachedCRMQuery(key, 5000, async () => {
      const rows = await LeadProperty.aggregate([
         { $match: filter },
         ...(retryOnly ? retryCallQueueStages() : []),
         parsingPropertyLookup(),
         { $project: { stage: parsingStageExpression(now) } },
         { $group: { _id: '$stage', count: { $sum: 1 } } },
      ]);
      return Object.fromEntries(rows.map(row => [row._id, row.count]));
   });
}
