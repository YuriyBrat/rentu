import connectDB from '@/config/database';
import Employee from '@/models/Employee';
import { getSessionUser } from '@/utils/getSessionUser';
import { CALL_CENTER_ROLES } from '@/utils/crm/callCenter';

export async function GET() {
   const session = await getSessionUser();
   if (!session?.user) return Response.json({ error: 'Увійди в CRM.' }, { status: 401 });
   if (!['owner', 'admin', 'manager', 'realtor'].includes(session.role)) return Response.json({ error: 'Недостатньо прав.' }, { status: 403 });
   await connectDB();
   const items = await Employee.find({ isActive: true, role: { $in: CALL_CENTER_ROLES } }).select('name fullName surname role').sort({ name: 1, _id: 1 }).lean();
   return Response.json({ items }, { headers: { 'Cache-Control': 'no-store' } });
}
