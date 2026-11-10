import LeadProperty from '@/models/LeadProperty';
import Property from '@/models/Property';
import { canonicalLead, assertObjectActor } from '@/utils/crm/parsingObjects';
import { buildPropertyAccessFilter, combineMongoFilters } from '@/utils/crm/accessControl';
import { canViewPropertyOwnerContacts, redactPropertyOwnerContactText } from '@/utils/crm/propertyVisibility';

// Only explicit identity links belong to the same history; a matching phone is not a link.
export async function parsingCommunicationScope(entityId, actor) {
   assertObjectActor(actor);
   const canonical = await canonicalLead(entityId);
   const leads = [canonical.toObject()];
   let frontier = [canonical._id];
   const seen = new Set(frontier.map(String));
   while (frontier.length) {
      const children = await LeadProperty.find({ duplicateOf: { $in: frontier } })
         .select('_id propertyId duplicatePropertyId phone leadname email').lean();
      frontier = [];
      for (const child of children) {
         if (seen.has(String(child._id))) continue;
         seen.add(String(child._id)); leads.push(child); frontier.push(child._id);
      }
   }
   const leadIds = leads.map(lead => lead._id);
   const propertyIds = leads.flatMap(lead => [lead.propertyId, lead.duplicatePropertyId]).filter(Boolean);
   const properties = await Property.find({ $or: [
      { sourceLeadId: { $in: leadIds } }, { _id: { $in: propertyIds } },
   ] }).select('_id assignee createdByEmployee owner owners phoneKeys').lean();
   const access = await buildPropertyAccessFilter(actor, { agencyCatalog: true });
   const visible = await Property.find(combineMongoFilters({ _id: { $in: properties.map(item => item._id) } }, access)).select('_id').lean();
   const hiddenContacts = properties.filter(item => !canViewPropertyOwnerContacts(actor, item));
   return {
      filter: { $or: [
         { entityType: 'leadProperty', entityId: { $in: leadIds } },
         { entityType: 'property', entityId: { $in: visible.map(item => item._id) } },
      ] },
      redact(items) {
         // Old notes can contain a copy of the source phone or a linked owner's contacts.
         if (!hiddenContacts.length) return items;
         return [...hiddenContacts, ...leads].reduce((result, source) => redactPropertyOwnerContactText(source, result), items);
      },
   };
}
