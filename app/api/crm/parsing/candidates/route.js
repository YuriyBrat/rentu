import { Types } from 'mongoose';
import connectDB from '@/config/database';
import LeadProperty from '@/models/LeadProperty';
import Property from '@/models/Property';
import { getSessionUser } from '@/utils/getSessionUser';
import { assertObjectActor, parsingCandidateForUser } from '@/utils/crm/parsingObjects';
import { withPropertyOwnerContactScope } from '@/utils/crm/propertyVisibility';
export const dynamic = 'force-dynamic';

export async function GET(request) {
   try {
      const actor = await withPropertyOwnerContactScope(await getSessionUser());
      assertObjectActor(actor);
      const params = new URL(request.url).searchParams, q = String(params.get('q') || '').trim().slice(0, 160);
      if (q.length < 2) return Response.json({ items: [] });
      await connectDB();
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const filter = { duplicateOf: null, stage: { $in: params.get('includeNew') === 'true' ? ['raw', 'processing', 'called', 'qualified', 'moved'] : ['qualified', 'moved'] } };
      const exclude = params.get('exclude');
      if (Types.ObjectId.isValid(exclude)) filter._id = { $ne: new Types.ObjectId(exclude) };
      filter.$or = ['title', 'location_text', 'phone', 'sourceUrl'].map(key => ({ [key]: { $regex: escaped, $options: 'i' } }));
      if (Types.ObjectId.isValid(q)) filter.$or.push({ _id: new Types.ObjectId(q) }, { propertyId: new Types.ObjectId(q) });
      const digits = q.replace(/\D/g, '');
      if (digits.length >= 7) filter.$or.push({ phoneKeys: { $regex: digits.slice(-9) } });
      const items = await LeadProperty.find(filter).select('title location_text location type_estate type_deal rooms square_tot floor floors cost currency leadname phone email source sourceUrl sourceId reamakId stage propertyId updatedAt createdAt').sort({ updatedAt: -1 }).limit(20)
         .populate({ path: 'propertyId', select: 'title crmStage actualityGroup assignee createdByEmployee owner', populate: { path: 'assignee', select: 'name fullName surname' } }).lean();
      const counts = await LeadProperty.aggregate([{ $match: { duplicateOf: { $in: items.map(item => item._id) } } }, { $group: { _id: '$duplicateOf', count: { $sum: 1 } } }]);
      const byId = new Map(counts.map(item => [String(item._id), item.count]));
      return Response.json({ items: items.map(item => ({ ...parsingCandidateForUser(actor, item, item.propertyId), propertyId: item.propertyId ? { _id: item.propertyId._id, title: item.propertyId.title, crmStage: item.propertyId.crmStage } : null, duplicateCount: byId.get(String(item._id)) || 0 })) }, { headers: { 'Cache-Control': 'no-store' } });
   } catch (error) { return Response.json({ error: error.status ? error.message : 'Не вдалося знайти оголошення.' }, { status: error.status || 500 }); }
}
