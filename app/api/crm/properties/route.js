import connectDB from '@/config/database';
import Property from '@/models/Property';
import OperationEvent from '@/models/OperationEvent';
import FinanceEvent from '@/models/FinanceEvent';
import {
   OPERATION_EVENT_FIELDS,
   logActivity,
   pickActivitySnapshot,
} from '@/utils/crm/activityLog';
import { getSessionUser } from '@/utils/getSessionUser';
import { buildPropertyAccessFilter, combineMongoFilters } from '@/utils/crm/accessControl';
import { buildPropertyOwnerContactFilter, serializePropertyForUser, withPropertyOwnerContactScope } from '@/utils/crm/propertyVisibility';
import cloudinary from '@/config/cloudinary';
import { Types } from 'mongoose';

const MAX_FILES = 25;

const STAGE_FOLDERS = {
   draft: 'draft',
   processed: 'processed',
   branded: 'branded',
};

function normalizeStage(value) {
   if (value === 'processed') return 'processed';
   if (value === 'branded') return 'branded';
   return 'draft';
}

function parseNumber(value) {
   if (value === undefined || value === null || value === '') return undefined;
   const n = Number(value);
   return Number.isNaN(n) ? undefined : n;
}

function parseDate(value) {
   if (!value) return undefined;
   const d = new Date(value);
   return Number.isNaN(d.getTime()) ? undefined : d;
}

function getImageBestUrl(img) {
   return (
      img?.variants?.branded ||
      img?.brandedUrl ||
      img?.variants?.card ||
      img?.processedUrl ||
      img?.url ||
      ''
   );
}

function escapeRegex(value) {
   return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getLossReasonFromStatus(status = '') {
   const value = String(status || '').toLowerCase();
   if (value.includes('реалізований не мною')) return 'sold_by_other';
   if (value.includes('знятий з реалізації')) return 'owner_removed';
   return 'other';
}

function emptyOperationSummary() {
   return {
      showingsCount: 0,
      pzsCount: 0,
      activePzsCount: 0,
      newClientsCount: 0,
      depositCount: 0,
      activeDepositCount: 0,
      persCount: 0,
      lossCount: 0,
      lastOperationAt: null,
      lastFinanceAt: null,
   };
}

async function buildOperationSummaries(propertyIds = []) {
   if (!propertyIds.length) return new Map();

   const [operationRows, financeRows] = await Promise.all([
      OperationEvent.aggregate([
         { $match: { property: { $in: propertyIds } } },
         {
            $group: {
               _id: '$property',
               showingsCount: { $sum: { $cond: [{ $eq: ['$type', 'showing'] }, 1, 0] } },
               pzsCount: { $sum: { $cond: [{ $eq: ['$type', 'pzs'] }, 1, 0] } },
               activePzsCount: {
                  $sum: {
                     $cond: [
                        {
                           $and: [
                              { $eq: ['$type', 'pzs'] },
                              { $in: ['$pzs.status', ['active', 'paused', 'deposit']] },
                           ],
                        },
                        1,
                        0,
                     ],
                  },
               },
               lossCount: { $sum: { $cond: [{ $eq: ['$type', 'loss'] }, 1, 0] } },
               newClientsCount: { $sum: { $cond: [{ $eq: ['$resultBuyer', 'new_client'] }, 1, 0] } },
               lastOperationAt: { $max: '$occurredAt' },
            },
         },
      ]),
      FinanceEvent.aggregate([
         { $match: { property: { $in: propertyIds } } },
         {
            $group: {
               _id: '$property',
               depositCount: { $sum: { $cond: [{ $eq: ['$financeType', 'deposit'] }, 1, 0] } },
               activeDepositCount: {
                  $sum: {
                     $cond: [
                        {
                           $and: [
                              { $eq: ['$financeType', 'deposit'] },
                              { $ne: ['$status', 'failed'] },
                           ],
                        },
                        1,
                        0,
                     ],
                  },
               },
               persCount: {
                  $sum: {
                     $cond: [
                        {
                           $and: [
                              { $eq: ['$financeType', 'reregistration'] },
                              { $ne: ['$status', 'failed'] },
                           ],
                        },
                        1,
                        0,
                     ],
                  },
               },
               lastFinanceAt: { $max: '$occurredAt' },
            },
         },
      ]),
   ]);

   const summaries = new Map();
   const ensure = (id) => {
      const key = id?.toString?.() || String(id || '');
      if (!summaries.has(key)) summaries.set(key, emptyOperationSummary());
      return summaries.get(key);
   };

   operationRows.forEach((row) => {
      const summary = ensure(row._id);
      summary.showingsCount = row.showingsCount || 0;
      summary.pzsCount = row.pzsCount || 0;
      summary.activePzsCount = row.activePzsCount || 0;
      summary.lossCount = row.lossCount || 0;
      summary.newClientsCount = row.newClientsCount || 0;
      summary.lastOperationAt = row.lastOperationAt || null;
   });

   financeRows.forEach((row) => {
      const summary = ensure(row._id);
      summary.depositCount = row.depositCount || 0;
      summary.activeDepositCount = row.activeDepositCount || 0;
      summary.persCount = row.persCount || 0;
      summary.lastFinanceAt = row.lastFinanceAt || null;
   });

   return summaries;
}

// function buildImageVariants(publicId, stage) {
//    const preview = cloudinary.url(publicId, {
//       width: 400,
//       height: 300,
//       crop: 'fill',
//       gravity: 'auto',
//       fetch_format: 'auto',
//       quality: 'auto',
//       secure: true,
//    });

//    const card = cloudinary.url(publicId, {
//       width: 900,
//       height: 650,
//       crop: 'fill',
//       gravity: 'auto',
//       fetch_format: 'auto',
//       quality: 'auto',
//       secure: true,
//    });

//    const full = cloudinary.url(publicId, {
//       width: 2000,
//       height: 1500,
//       crop: 'limit',
//       fetch_format: 'auto',
//       quality: 'auto',
//       secure: true,
//    });

//    return {
//       preview,
//       card,
//       full,
//       branded: stage === 'branded' ? card : '',
//    };
// };

function buildImageVariants(publicId, stage = 'draft') {
   return {
      preview: cloudinary.url(publicId, {
         width: 400,
         height: 300,
         crop: 'fill',
         gravity: 'auto',
         fetch_format: 'auto',
         quality: 'auto',
         secure: true,
      }),
      card: cloudinary.url(publicId, {
         width: 900,
         height: 650,
         crop: 'fill',
         gravity: 'auto',
         fetch_format: 'auto',
         quality: 'auto',
         secure: true,
      }),
      full: cloudinary.url(publicId, {
         width: 2000,
         height: 1500,
         crop: 'limit',
         fetch_format: 'auto',
         quality: 'auto',
         secure: true,
      }),
      branded:
         stage === 'branded'
            ? cloudinary.url(publicId, {
               width: 900,
               height: 650,
               crop: 'fill',
               gravity: 'auto',
               fetch_format: 'auto',
               quality: 'auto',
               secure: true,
            })
            : '',
   };
};


async function uploadToCloudinary(file, folder) {
   const arrayBuffer = await file.arrayBuffer();
   const buffer = Buffer.from(new Uint8Array(arrayBuffer));
   const base64 = buffer.toString('base64');
   const mime = file.type || 'image/jpeg';

   const result = await cloudinary.uploader.upload(`data:${mime};base64,${base64}`, {
      folder,
      resource_type: 'image',
   });

   return result;
}

function mapPropertyListItem(item) {
   const visibleImages = (Array.isArray(item.images) ? item.images : [])
      .filter((img) => !img?.isHidden)
      .sort((a, b) => (a?.sortOrder ?? 0) - (b?.sortOrder ?? 0));

   const main = visibleImages.find((img) => img?.isMain) || visibleImages[0];

   return {
      ...item,
      _id: item._id?.toString?.() || item._id,
      mainImage: getImageBestUrl(main) || '/krm/logo-krm.png',
      images: visibleImages.map((img) => getImageBestUrl(img)).filter(Boolean),
   };
}

// GET /api/crm/properties
export const GET = async (req) => {
   try {
      await connectDB();

      const sessionUser = await withPropertyOwnerContactScope(await getSessionUser().catch(() => null));
      if (!sessionUser) return Response.json({ error: 'Unauthorized' }, { status: 401 });

      const sp = req.nextUrl.searchParams;

      const page = Math.max(parseInt(sp.get('page') || '1', 10), 1);
      const pageSize = Math.min(Math.max(parseInt(sp.get('pageSize') || '12', 10), 1), 100);
      const skip = (page - 1) * pageSize;

      const q = (sp.get('q') || '').trim();

      const assignee = sp.get('assignee');
      const crmGeneratorOwner = sp.get('crmGeneratorOwner');
      const actualityGroup = sp.get('actualityGroup');
      const crmStage = sp.get('crmStage');
      const type_estate = sp.get('type_estate');
      const isPublic = sp.get('isPublic');

      const filter = { mergedIntoProperty: null };

      if (assignee) {
         const assigneeIds = assignee
            .split(',')
            .map((x) => x.trim())
            .filter((id) => Types.ObjectId.isValid(id));
         if (assigneeIds.length) {
            filter.assignee = assigneeIds.length > 1 ? { $in: assigneeIds } : assigneeIds[0];
         }
      }

      if (crmGeneratorOwner && Types.ObjectId.isValid(crmGeneratorOwner)) {
         const ownerFilter = {
            $or: [
               { assignee: crmGeneratorOwner },
               { createdByEmployee: crmGeneratorOwner },
            ],
         };

         if (Array.isArray(filter.$and)) {
            filter.$and.push(ownerFilter);
         } else {
            filter.$and = [ownerFilter];
         }
      }

      if (actualityGroup) {
         filter.actualityGroup = actualityGroup;
      }

      if (crmStage && !(crmStage === 'work' && actualityGroup === 'inactive')) {
         if (crmStage === 'work') {
            filter.$and = [{
               $or: [
                  { crmStage: { $in: ['rs', 'ds', 'zs'] } },
                  { crmStage: { $exists: false } },
                  { crmStage: '' },
               ],
            }];
         } else if (crmStage.includes(',')) {
            filter.crmStage = { $in: crmStage.split(',').map((x) => x.trim()).filter(Boolean) };
         } else {
            filter.crmStage = crmStage;
         }
      }

      if (type_estate) {
         filter.type_estate = type_estate;
      }

      if (isPublic === 'true') {
         filter.isPublic = true;
      }

      if (isPublic === 'false') {
         filter.isPublic = false;
      }

      const mode = sp.get('mode');

      if (mode === 'rent') {
         filter.statusRent = { $in: ['rentActual', 'rentPause', 'rentRented'] };
      };
      if (mode === 'sale') {
         filter.type_deal = { $ne: 'оренда' };
      }

      if (q) {
         const safeQ = escapeRegex(q);
         const searchFilter = {
            $or: [
               { title: { $regex: safeQ, $options: 'i' } },
               { 'rentOptions.rentTitle': { $regex: safeQ, $options: 'i' } },
               { location_text: { $regex: safeQ, $options: 'i' } },
               { 'location.city': { $regex: safeQ, $options: 'i' } },
               { 'location.street': { $regex: safeQ, $options: 'i' } },
               { 'location.number': { $regex: safeQ, $options: 'i' } },
               combineMongoFilters(
                  { 'owners.phones': { $regex: safeQ, $options: 'i' } },
                  buildPropertyOwnerContactFilter(sessionUser)
               ),
            ],
         };

         if (Types.ObjectId.isValid(q)) {
            searchFilter.$or.push({ _id: q }, { sourceLeadId: q });
         }

         if (Array.isArray(filter.$and)) {
            filter.$and.push(searchFilter);
         } else {
            filter.$or = searchFilter.$or;
         }
      }

      const accessFilter = await buildPropertyAccessFilter(sessionUser, {
         agencyCatalog: sp.get('catalog') === 'agency',
      });
      const scopedFilter = combineMongoFilters(filter, accessFilter);

      const total = await Property.countDocuments(scopedFilter);
      const now = new Date();
      const sevenDaysAgo = new Date(now);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      const monthAgo = new Date(now);
      monthAgo.setMonth(monthAgo.getMonth() - 1);
      const threeMonthsAgo = new Date(now);
      threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

      const movementBaseFilter = { ...filter };
      delete movementBaseFilter.actualityGroup;
      const movementFilter = combineMongoFilters(movementBaseFilter, accessFilter);
      delete movementFilter.actualityGroup;
      const movementPropertyIds = await Property.distinct('_id', movementFilter);
      const successfulPersStatuses = ['completed_success', 'completed_improved', 'completed_worse'];
      const missingOriginDate = {
         $or: [
            { 'originAction.occurredAt': null },
            { 'originAction.occurredAt': { $exists: false } },
         ],
      };
      const missingInspectedDate = {
         $or: [
            { inspectedAt: null },
            { inspectedAt: { $exists: false } },
         ],
      };
      const appearedSince = (date) => ({
         $and: [
            movementFilter,
            {
               $or: [
                  { 'originAction.occurredAt': { $gte: date } },
                  {
                     $and: [
                        missingOriginDate,
                        { inspectedAt: { $gte: date } },
                     ],
                  },
                  {
                     $and: [
                        missingOriginDate,
                        missingInspectedDate,
                        { createdAt: { $gte: date } },
                     ],
                  },
               ],
            },
         ],
      });
      const inactiveSince = (date) => ({
         $and: [
            movementFilter,
            { actualityGroup: 'inactive' },
            { actualityStatus: { $ne: 'Неактуальний. Реалізований мною' } },
            {
               $or: [
                  { inactiveAt: { $gte: date } },
                  {
                     $and: [
                        { $or: [{ inactiveAt: null }, { inactiveAt: { $exists: false } }] },
                        { updatedAt: { $gte: date } },
                     ],
                  },
               ],
            },
         ],
      });
      const soldSince = async (date) => {
         const persIds = await FinanceEvent.distinct('property', {
            financeType: 'reregistration',
            status: { $in: successfulPersStatuses },
            occurredAt: { $gte: date },
            property: { $in: movementPropertyIds },
         });

         return new Set(
            persIds
               .map((id) => id?.toString?.() || String(id || ''))
               .filter(Boolean)
         ).size;
      };

      const portfolioRowsPromise = Property.aggregate([
         { $match: scopedFilter },
         {
            $group: {
               _id: { $ifNull: ['$currency', 'USD'] },
               value: { $sum: { $ifNull: ['$cost', 0] } },
               count: { $sum: 1 },
            },
         },
         { $sort: { value: -1 } },
      ]);

      const [
         created7d,
         created30d,
         created90d,
         inactive7d,
         inactive30d,
         inactive90d,
         sold7d,
         sold30d,
         sold90d,
         portfolioRows,
      ] = await Promise.all([
         Property.countDocuments(appearedSince(sevenDaysAgo)),
         Property.countDocuments(appearedSince(monthAgo)),
         Property.countDocuments(appearedSince(threeMonthsAgo)),
         Property.countDocuments(inactiveSince(sevenDaysAgo)),
         Property.countDocuments(inactiveSince(monthAgo)),
         Property.countDocuments(inactiveSince(threeMonthsAgo)),
         soldSince(sevenDaysAgo),
         soldSince(monthAgo),
         soldSince(threeMonthsAgo),
         portfolioRowsPromise,
      ]);

      const rawItems = await Property.find(scopedFilter)
         .select('-workHistory')
         .populate('assignee', 'name fullName surname phone email avatar')
         .populate('createdByEmployee', 'name fullName surname')
         .populate('rentOptions.rentStory.rentedByEmployee', 'name fullName surname phone email avatar')
         .populate('rentOptions.rentHistory.rentedByEmployee', 'name fullName surname phone email avatar')
         .populate('strategyApprovedBy', 'name fullName surname phone email avatar')
         .populate('advertisingSettings.assignedEmployee', 'name fullName surname phone email avatar role')
         .populate('shareLinks.createdByEmployee', 'name fullName surname')
         .sort({ updatedAt: -1 })
         .skip(skip)
         .limit(pageSize)
         .lean();

      // const items = rawItems.map((item) => ({
      //    ...item,
      //    _id: item._id?.toString?.() || item._id,
      // }));
      const operationSummaries = await buildOperationSummaries(rawItems.map((item) => item._id).filter(Boolean));

      const items = rawItems.map((item) => {
         const rentTitle = item?.rentOptions?.rentTitle?.trim?.() || '';
         const saleTitle = item?.title?.trim?.() || '';
         const displayTitle =
            mode === 'rent'
               ? (rentTitle || saleTitle || 'Без назви')
               : (saleTitle || rentTitle || 'Без назви');

         return serializePropertyForUser(sessionUser, {
            ...item,
            _id: item._id?.toString?.() || item._id,
            displayTitle,
            operationSummary: operationSummaries.get(item._id?.toString?.() || String(item._id)) || emptyOperationSummary(),
         });
      });

      return new Response(JSON.stringify({
         total,
         page,
         pageSize,
         summary: {
            total,
            created7d,
            created30d,
            created90d,
            inactive7d,
            inactive30d,
            inactive90d,
            sold7d,
            sold30d,
            sold90d,
            portfolioValue: portfolioRows.map((row) => ({
               currency: row._id || 'USD',
               value: row.value || 0,
               count: row.count || 0,
            })),
         },
         items,
      }), {
         status: 200,
      });
   } catch (error) {
      console.log(error);
      return new Response('Помилка сервера отримання обєктів', { status: 500 });
   }
};




// POST /api/crm/properties
export const POST = async (request) => {
   try {
      await connectDB();

      const sessionUser = await withPropertyOwnerContactScope(await getSessionUser().catch(() => null));
      const userId = sessionUser?.userId || null;

      const formData = await request.formData();

      const imagesFiles = formData
         .getAll('images')
         .filter((f) => f && f.name)
         .slice(0, MAX_FILES);

      let imagesMeta = [];
      try {
         imagesMeta = JSON.parse(formData.get('imagesMeta') || '[]');
         if (!Array.isArray(imagesMeta)) imagesMeta = [];
      } catch {
         imagesMeta = [];
      }

      const advantages = formData
         .getAll('advantages')
         .map((x) => String(x).trim())
         .filter(Boolean);

      const disadvantages = formData
         .getAll('disadvantages')
         .map((x) => String(x).trim())
         .filter(Boolean);

      const toNumber = (value) => {
         if (value === undefined || value === null || value === '') return undefined;
         const n = Number(value);
         return Number.isNaN(n) ? undefined : n;
      };

      const toDate = (value) => {
         if (!value) return undefined;
         const d = new Date(value);
         return Number.isNaN(d.getTime()) ? undefined : d;
      };

      const toObjectId = (value) => {
         if (!value) return undefined;
         return Types.ObjectId.isValid(value) ? value : undefined;
      };

      const normalizeRentHistory = (items = []) =>
         (Array.isArray(items) ? items : [])
            .map((row) => ({
               rentedAt: toDate(row?.rentedAt),
               movedOutAt: toDate(row?.movedOutAt),
               rentedByType: row?.rentedByType || '',
               rentedByEmployee: toObjectId(row?.rentedByEmployee?._id || row?.rentedByEmployee) || null,
               note: row?.note || '',
               createdAt: toDate(row?.createdAt) || new Date(),
            }))
            .filter((row) => row.rentedAt || row.movedOutAt || row.rentedByType || row.rentedByEmployee || row.note);

      const parseOriginAction = () => {
         let raw = {};
         try {
            raw = JSON.parse(formData.get('originAction') || '{}');
            if (!raw || typeof raw !== 'object') raw = {};
         } catch {
            raw = {};
         }
         const kind = ['review', 'showing', 'manual'].includes(raw.kind) ? raw.kind : '';
         const occurredAt = toDate(raw.occurredAt);
         const sourceOperationEvent = kind === 'showing' ? toObjectId(raw.sourceOperationEvent) : undefined;
         return {
            kind,
            occurredAt: occurredAt || null,
            sourceOperationEvent: sourceOperationEvent || null,
            note: String(raw.note || '').trim(),
         };
      };

      const normalizeStage = (value) => {
         if (value === 'processed') return 'processed';
         if (value === 'branded') return 'branded';
         return 'draft';
      };

      // const propertyData = {
      //    owner: userId || undefined,

      //    isPublic: formData.get('isPublic') === 'true',

      //    actualityGroup: formData.get('actualityGroup') || 'active',
      //    actualityStatus: formData.get('actualityStatus') || 'Актуальний. Продзвін',
      //    lastContactAt: toDate(formData.get('lastContactAt')),
      //    nextCheckAt: toDate(formData.get('nextCheckAt')),
      //    actualityNote: formData.get('actualityNote') || '',

      //    disadvantages,

      //    type_estate: formData.get('type_estate') || '',
      //    type_deal: formData.get('type_deal') || '',
      //    title: formData.get('title') || '',

      //    location_text: formData.get('location_text') || '',
      //    location: {
      //       city: formData.get('location.city') || '',
      //       street: formData.get('location.street') || '',
      //       number: formData.get('location.number') || '',
      //    },

      //    rooms: toNumber(formData.get('rooms')),
      //    square_tot: toNumber(formData.get('square_tot')),
      //    square_liv: toNumber(formData.get('square_liv')),
      //    square_kit: toNumber(formData.get('square_kit')),
      //    square_area: toNumber(formData.get('square_area')),
      //    square_use: toNumber(formData.get('square_use')),
      //    area_unit: formData.get('area_unit') || '',

      //    floor: toNumber(formData.get('floor')),
      //    floors: toNumber(formData.get('floors')),

      //    type_building: formData.get('type_building') || '',
      //    type_walls: formData.get('type_walls') || '',
      //    balconies: toNumber(formData.get('balconies')),

      //    height_wall: toNumber(formData.get('height_wall')),

      //    type_using: formData.get('type_using') || '',
      //    type_commerce: formData.get('type_commerce') || '',
      //    type_house: formData.get('type_house') || '',
      //    purpose_area: formData.get('purpose_area') || '',

      //    cost: toNumber(formData.get('cost')),
      //    currency: formData.get('currency') || 'USD',

      //    description: formData.get('description') || '',

      //    advantages,

      //    images: [],
      // };
      let owners = [];
      try {
         owners = JSON.parse(formData.get('owners') || '[]');
         if (!Array.isArray(owners)) owners = [];
      } catch {
         owners = [];
      }

      let rentOptions = {};
      try {
         rentOptions = JSON.parse(formData.get('rentOptions') || '{}');
         if (!rentOptions || typeof rentOptions !== 'object') rentOptions = {};
      } catch {
         rentOptions = {};
      }

      const statusRent = formData.get('statusRent') || 'rentNo';

      const assignee = formData.get('assignee') || '';
      const createdByEmployee = sessionUser?.employeeId || formData.get('createdByEmployee') || '';

      let businessScore = {};
      try {
         businessScore = JSON.parse(formData.get('businessScore') || '{}');
         if (!businessScore || typeof businessScore !== 'object') businessScore = {};
      } catch {
         businessScore = {};
      }

      const score = (value) => {
         const n = Number(value);
         if (!n || Number.isNaN(n)) return null;
         return Math.min(Math.max(n, 1), 5);
      };

      const propertyData = {
         owner: userId || undefined,

         isPublic: formData.get('isPublic') === 'true',

         actualityGroup: formData.get('actualityGroup') || 'active',
         actualityStatus: formData.get('actualityStatus') || 'Актуальний. Продзвін',
         lastContactAt: toDate(formData.get('lastContactAt')),
         nextCheckAt: toDate(formData.get('nextCheckAt')),
         actualityNote: formData.get('actualityNote') || '',
         inactiveAt: toDate(formData.get('inactiveAt')),
         inactiveNote: formData.get('inactiveNote') || '',
         crmStage: formData.get('crmStage') || 'rs',
         crmStageReason: formData.get('crmStageReason') || '',
         inspectedAt: toDate(formData.get('inspectedAt')),
         originAction: parseOriginAction(),

         disadvantages,

         type_estate: formData.get('type_estate') || '',
         type_deal: formData.get('type_deal') || '',
         title: formData.get('title') || '',

         location_text: formData.get('location_text') || '',
         location: {
            city: formData.get('location.city') || '',
            street: formData.get('location.street') || '',
            number: formData.get('location.number') || '',
         },

         rooms: toNumber(formData.get('rooms')),
         square_tot: toNumber(formData.get('square_tot')),
         square_liv: toNumber(formData.get('square_liv')),
         square_kit: toNumber(formData.get('square_kit')),
         square_area: toNumber(formData.get('square_area')),
         square_use: toNumber(formData.get('square_use')),
         area_unit: formData.get('area_unit') || '',

         floor: toNumber(formData.get('floor')),
         floors: toNumber(formData.get('floors')),

         type_building: formData.get('type_building') || '',
         type_walls: formData.get('type_walls') || '',
         balconies: toNumber(formData.get('balconies')),

         height_wall: toNumber(formData.get('height_wall')),

         type_using: formData.get('type_using') || '',
         type_commerce: formData.get('type_commerce') || '',
         type_house: formData.get('type_house') || '',
         purpose_area: formData.get('purpose_area') || '',

         cost: toNumber(formData.get('cost')),
         currency: formData.get('currency') || 'USD',

         description: formData.get('description') || '',

         advantages,

         statusRent,

         owners: owners
            .map((owner) => ({
               name: owner?.name || '',
               phones: Array.isArray(owner?.phones) ? owner.phones.filter(Boolean) : [],
               emails: Array.isArray(owner?.emails) ? owner.emails.filter(Boolean) : [],
               status: owner?.status || 'active',
               isPrimary: !!owner?.isPrimary,
               notes: owner?.notes || '',
            }))
            .filter((owner) => owner.name || owner.phones.length || owner.emails.length || owner.notes),

         assignee: toObjectId(assignee),
         createdByEmployee: toObjectId(createdByEmployee) || undefined,

         rentOptions: {
            price: toNumber(rentOptions?.price),
            currency: rentOptions?.currency || 'USD',
            rentTitle: rentOptions?.rentTitle || '',
            availableFrom: toDate(rentOptions?.availableFrom),
            adText: rentOptions?.adText || '',
            notes: rentOptions?.notes || '',
            conditions: Array.isArray(rentOptions?.conditions) ? rentOptions.conditions.filter(Boolean) : [],
            furniture: Array.isArray(rentOptions?.furniture) ? rentOptions.furniture.filter(Boolean) : [],
            appliances: Array.isArray(rentOptions?.appliances) ? rentOptions.appliances.filter(Boolean) : [],
            rentStory: {
               rentedAt: toDate(rentOptions?.rentStory?.rentedAt),
               rentedByType: rentOptions?.rentStory?.rentedByType || '',
               rentedByEmployee: toObjectId(rentOptions?.rentStory?.rentedByEmployee?._id || rentOptions?.rentStory?.rentedByEmployee),
               // rentedBy: ['employee', 'owner', 'competitor', 'other'].includes(rentOptions?.rentStory?.rentedBy)
               //    ? rentOptions.rentStory.rentedBy
               //    : '',
               rentedBy: rentOptions?.rentStory?.rentedBy || '',
               note: rentOptions?.rentStory?.note || '',
            },
            rentHistory: normalizeRentHistory(rentOptions?.rentHistory),
            lastActualizedAt: toDate(rentOptions?.lastActualizedAt),
         },

         source: formData.get('source') || '',
         strategyApprovedBy: formData.get('strategyApprovedBy') || null,
         strategyApprovedAt: formData.get('strategyApprovedAt')
            ? new Date(formData.get('strategyApprovedAt'))
            : null,

         businessScore: {
            finance: score(businessScore.finance),
            liquidity: score(businessScore.liquidity),
            loyalty: score(businessScore.loyalty),
            motivation: score(businessScore.motivation),
            problemFree: score(businessScore.problemFree),
            adAttractiveness: score(businessScore.adAttractiveness),
            adHistory: score(businessScore.adHistory),
            adStrategy: score(businessScore.adStrategy),
         },


         images: [],
      };

      // if (!propertyData.title?.trim()) {
      //    return new Response(JSON.stringify({ error: 'title required' }), { status: 400 });
      // }
      if (!propertyData.title?.trim() && !propertyData.rentOptions?.rentTitle?.trim()) {
         return new Response(JSON.stringify({ error: 'title required' }), { status: 400 });
      }

      if (propertyData.actualityGroup === 'inactive' && !propertyData.inactiveAt) {
         return Response.json({ error: 'inactive date required' }, { status: 400 });
      }

      if (propertyData.actualityGroup === 'inactive' && !String(propertyData.inactiveNote || '').trim()) {
         return Response.json({ error: 'inactive note required' }, { status: 400 });
      }

      // 1. створюємо об'єкт без фото
      const created = await Property.create(propertyData);

      if (created.actualityGroup === 'inactive' && String(created.actualityStatus || '').trim() !== 'Неактуальний. Реалізований мною') {
         const lossNote =
            String(created.inactiveNote || '').trim() ||
            String(created.actualityNote || '').trim() ||
            String(created.actualityStatus || '').trim();

         const lossEvent = await OperationEvent.create({
            type: 'loss',
            occurredAt: created.inactiveAt || new Date(),
            responsibleEmployee: created.assignee || sessionUser?.employeeId || null,
            property: created._id,
            propertyStage: created.actualityGroup || '',
            resultDescription: lossNote,
            loss: {
               target: 'object',
               reason: getLossReasonFromStatus(created.actualityStatus),
               note: lossNote,
               linkedPropertyStatus: created.actualityStatus || '',
            },
            createdByEmployee: sessionUser?.employeeId || null,
         });

         await logActivity({
            entityType: 'operation',
            entityId: lossEvent._id,
            action: 'created',
            sessionUser,
            source: 'properties',
            title: created.title || created.location_text || 'Втрата об’єкта',
            message: 'Створено подію втрати об’єкта',
            after: pickActivitySnapshot(lossEvent, OPERATION_EVENT_FIELDS),
            meta: {
               pageName: 'Об’єкти',
               pagePath: '/crm/objects3',
               operationType: 'loss',
               propertyId: created._id,
            },
         });
      }

      // 2. вантажимо фото послідовно у папки конкретного об'єкта
      const uploadedImages = [];

      for (let i = 0; i < imagesFiles.length; i++) {
         const file = imagesFiles[i];
         const meta = imagesMeta[i] || {};
         const stage = normalizeStage(meta?.stage);

         const folder = `karamax/properties/${created._id}/${stage}`;

         try {
            const result = await uploadToCloudinary(file, folder);
            const variants = buildImageVariants(result.public_id, stage);

            uploadedImages.push({
               url: result.secure_url,
               public_id: result.public_id,
               width: result.width,
               height: result.height,
               bytes: result.bytes,
               format: result.format,
               originalName: meta?.originalName || file?.name || 'image',

               isMain: !!meta?.isMain,
               sortOrder: typeof meta?.sortOrder === 'number' ? meta.sortOrder : i,

               stage,
               processedUrl: stage === 'processed' ? result.secure_url : '',
               brandedUrl: stage === 'branded' ? result.secure_url : '',

               isHidden: false,
               variants,
            });
         } catch (err) {
            console.error('Upload failed:', file?.name || 'file', err);
         }
      }

      uploadedImages.sort((a, b) => (a?.sortOrder ?? 0) - (b?.sortOrder ?? 0));

      if (uploadedImages.length > 0 && !uploadedImages.some((img) => img.isMain)) {
         uploadedImages[0].isMain = true;
      }

      created.images = uploadedImages;
      await created.save();

      return new Response(JSON.stringify({ item: serializePropertyForUser(sessionUser, created) }), { status: 201 });
   } catch (error) {
      console.log(error);
      return new Response('Error to add property', { status: 500 });
   }
};
