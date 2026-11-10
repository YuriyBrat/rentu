const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { File } = require('node:buffer');

test('retrying a partially failed intake upload retains completed photos without uploading them again', async () => {
   const formSource = fs.readFileSync('utils/crm/propertyFormData.js', 'utf8').replace('export function', 'function');
   const { buildPropertyFormData } = vm.runInNewContext(formSource + '\n({buildPropertyFormData});', { FormData });
   const source = fs.readFileSync('utils/crm/propertyApi.js', 'utf8').replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/export async function/g, 'async function');
   let images = [{ url: 'existing.jpg', stage: 'processed', isMain: true }], failSecond = true;
   const uploads = [];
   const { updateProperty } = vm.runInNewContext(source + '\n({updateProperty});', {
      FormData, buildPropertyFormData, SAFE_IMAGE_PAYLOAD_BYTES: 4000000,
      buildImageUploadBatches: files => [files],
      fetch: async (url, options) => {
         if (options.method === 'PATCH') {
            images = JSON.parse(options.body.get('existingImages'));
            return Response.json({ item: { _id: 'property', images } });
         }
         const stage = options.body.get('stage');
         if (stage === 'branded' && failSecond) { failSecond = false; return new Response('Temporary upload failure', { status: 503 }); }
         const files = options.body.getAll('images');
         uploads.push(...files.map(file => file.name));
         images.push(...files.map(file => ({ url: file.name + '.jpg', stage, originalName: file.name })));
         return Response.json({ images });
      },
   });
   const first = new File(['first'], 'first'), second = new File(['second'], 'second');
   const payload = { title: 'Apartment', images: [...images, { file: first, stage: 'processed' }, { file: second, stage: 'branded' }] };
   const uploadedFiles = new Map();
   await assert.rejects(updateProperty('property', payload, { uploadedFiles }), /Temporary upload failure/);
   await updateProperty('property', payload, { uploadedFiles });
   assert.deepEqual(uploads, ['first', 'second']);
   assert.deepEqual(images.map(image => image.url), ['existing.jpg', 'first.jpg', 'second.jpg']);
});

test('source intake uploads can retry batches without creating or updating any Property', async () => {
   const source = fs.readFileSync('utils/crm/propertyApi.js', 'utf8').replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/export async function/g, 'async function');
   const uploads = []; let fail = true;
   const { uploadParsingIntakeImages } = vm.runInNewContext(source + '\n({uploadParsingIntakeImages});', {
      FormData, SAFE_IMAGE_PAYLOAD_BYTES: 4000000, buildImageUploadBatches: files => [files],
      fetch: async (url, options) => {
         assert.equal(url, '/api/crm/parsing/source/object'); assert.equal(options.body.get('submissionId'), 'submission');
         const stage = options.body.get('stage');
         if (stage === 'branded' && fail) { fail = false; return Response.json({ error: 'Retry upload' }, { status: 503 }); }
         const files = options.body.getAll('images'); uploads.push(...files.map(file => file.name));
         return Response.json({ images: files.map(file => ({ url: file.name + '.jpg', public_id: file.name, stage })) });
      },
   });
   const first = new File(['first'], 'first'), second = new File(['second'], 'second');
   const payload = { title: 'Apartment', images: [{ file: first, stage: 'processed', isMain: true }, { file: second, stage: 'branded' }] };
   const uploadedFiles = new Map();
   await assert.rejects(uploadParsingIntakeImages('source', 'submission', payload, uploadedFiles), /Retry upload/);
   const result = await uploadParsingIntakeImages('source', 'submission', payload, uploadedFiles);
   assert.deepEqual(uploads, ['first', 'second']);
   assert.equal(result.images.length, 2); assert.equal(result.images[0].url, 'first.jpg'); assert.equal(result.images[0].isMain, true);
   assert.ok(result.images.every(image => !image.file));
});
