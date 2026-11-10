import connectDB from '@/config/database';
import { getSessionUser } from '@/utils/getSessionUser';
import { getParsingObject, getParsingIntake, mutateParsingObject, assertObjectActor } from '@/utils/crm/parsingObjects';
import { isNavodkaOriginAllowed } from '@/utils/crm/navodky.mjs';
import cloudinary from '@/config/cloudinary';
import { createHash } from 'crypto';
export const dynamic = 'force-dynamic';

const reply = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
function failure(error) {
   if (!error.status) console.error('Parsing object workflow:', error.message);
   return reply({ error: error.status ? error.message : 'Не вдалося зберегти зміни. Спробуй ще раз.' }, error.status || 500);
}
export async function GET(_request, { params }) {
   try {
      const actor = await getSessionUser(); assertObjectActor(actor);
      await connectDB();
      return reply(await getParsingObject(params.id, actor));
   } catch (error) { return failure(error); }
}
export async function POST(request, { params }) {
   try {
      const actor = await getSessionUser(); assertObjectActor(actor, true);
      if (!isNavodkaOriginAllowed(request.headers.get('origin'), { requestOrigin: new URL(request.url).origin, host: request.headers.get('host') })) return reply({ error: 'Недозволене джерело запиту.' }, 403);
      await connectDB();
      if ((request.headers.get('content-type') || '').includes('multipart/form-data')) {
         const form = await request.formData(), submissionId = String(form.get('submissionId') || '');
         const intake = await getParsingIntake(params.id, actor, submissionId);
         const stage = ['processed', 'branded'].includes(form.get('stage')) ? form.get('stage') : 'draft';
         const files = form.getAll('images');
         if (!files.length || files.length > 25 || files.some(file => !file.type?.startsWith('image/') || file.size > 8 * 1024 * 1024)) return reply({ error: 'Некоректні фото або завеликий пакет.' }, 400);
         const images = [];
         for (const file of files) {
            const buffer = Buffer.from(await file.arrayBuffer());
            const key = createHash('sha256').update(submissionId).update(buffer).digest('hex');
            const uploaded = await cloudinary.uploader.upload(`data:${file.type};base64,${buffer.toString('base64')}`, { public_id: `karamax/properties/${intake.propertyId}/${stage}/${key}`, overwrite: false, resource_type: 'image' });
            images.push({ url: uploaded.secure_url, public_id: uploaded.public_id, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, format: uploaded.format, originalName: file.name, stage, isHidden: false,
               processedUrl: stage === 'processed' ? uploaded.secure_url : '', brandedUrl: stage === 'branded' ? uploaded.secure_url : '',
               variants: { card: cloudinary.url(uploaded.public_id, { width: 900, height: 650, crop: 'limit', secure: true, fetch_format: 'auto', quality: 'auto' }) } });
         }
         return reply(await mutateParsingObject(params.id, { action: 'attach-images', submissionId }, actor, { uploadedImages: images }));
      }
      const body = await request.json();
      return reply(await mutateParsingObject(params.id, body, actor));
   } catch (error) { return failure(error); }
}
