import { buildPropertyFormData } from './propertyFormData';
import {
   buildImageUploadBatches,
   SAFE_IMAGE_PAYLOAD_BYTES,
} from './clientImageTools';

function splitPropertyImages(payload, uploadedFiles) {
   const fileImages = [];
   const existingImages = [];

   (payload.images || []).forEach((image, index) => {
      if (image?.file && uploadedFiles?.has(image.file)) {
         existingImages.push({ ...uploadedFiles.get(image.file), isMain: !!image.isMain, sortOrder: index });
      } else if (image?.file) {
         fileImages.push({
            ...image,
            sortOrder: index,
            stage: image.stage || payload.photoStage || 'draft',
         });
      } else {
         existingImages.push({
            ...image,
            sortOrder: index,
            stage: image.stage || 'draft',
         });
      }
   });

   fileImages.sort((a, b) => {
      if (!!a.isMain !== !!b.isMain) return a.isMain ? -1 : 1;
      return Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
   });

   return {
      payloadWithoutNewImages: {
         ...payload,
         images: existingImages,
      },
      fileImages,
   };
}

async function uploadPropertyImageBatches(propertyId, fileImages, uploadedFiles) {
   if (!propertyId || !fileImages.length) return;

   const byStage = new Map();
   fileImages.forEach((image) => {
      const stage = image.stage || 'draft';
      if (!byStage.has(stage)) byStage.set(stage, []);
      byStage.get(stage).push(image.file);
   });

   for (const [stage, files] of byStage.entries()) {
      const batches = buildImageUploadBatches(files, {
         maxPayloadBytes: SAFE_IMAGE_PAYLOAD_BYTES,
      });

      for (const batch of batches) {
         const fd = new FormData();
         batch.forEach((file) => fd.append('images', file));
         fd.append('stage', stage);

         const res = await fetch(`/api/crm/properties/${propertyId}/images`, {
            method: 'POST',
            body: fd,
         });

         if (!res.ok) {
            const text = await res.text();
            const error = new Error(text || 'Помилка завантаження фото');
            error.status = res.status;
            throw error;
         }
         if (uploadedFiles) {
            const result = await res.json();
            const added = (result.images || []).slice(-batch.length);
            batch.forEach((file, index) => { if (added[index]) uploadedFiles.set(file, added[index]); });
         }
      }
   }
}

export async function createProperty(payload) {
   const { payloadWithoutNewImages, fileImages } = splitPropertyImages(payload);
   const fd = buildPropertyFormData(payloadWithoutNewImages);

   const res = await fetch('/api/crm/properties', {
      method: 'POST',
      body: fd,
   });

   if (!res.ok) {
      const text = await res.text();
      const error = new Error(text || 'Помилка створення обʼєкта');
      error.status = res.status;
      throw error;
   }

   const created = await res.json();
   await uploadPropertyImageBatches(created?.item?._id, fileImages);
   return created;
}

// Upload into the source's reserved intake, without creating a Property draft.
export async function uploadParsingIntakeImages(leadId, submissionId, payload, uploadedFiles) {
   const { fileImages } = splitPropertyImages(payload, uploadedFiles);
   const stages = new Map();
   for (const image of fileImages) {
      if (!stages.has(image.stage)) stages.set(image.stage, []);
      stages.get(image.stage).push(image.file);
   }
   for (const [stage, files] of stages) {
      for (const batch of buildImageUploadBatches(files, { maxPayloadBytes: SAFE_IMAGE_PAYLOAD_BYTES })) {
         const form = new FormData();
         form.append('submissionId', submissionId); form.append('stage', stage);
         batch.forEach(file => form.append('images', file));
         const response = await fetch(`/api/crm/parsing/${leadId}/object`, { method: 'POST', body: form });
         const result = await response.json();
         if (!response.ok) throw new Error(result.error || 'Не вдалося завантажити фото. Повтори збереження.');
         if (result.images?.length !== batch.length) throw new Error('Не всі фото завантажилися. Повтори збереження.');
         batch.forEach((file, index) => { if (result.images?.[index]) uploadedFiles.set(file, result.images[index]); });
      }
   }
   return splitPropertyImages(payload, uploadedFiles).payloadWithoutNewImages;
}

export async function updateProperty(id, payload, { uploadedFiles } = {}) {
   const { payloadWithoutNewImages, fileImages } = splitPropertyImages(payload, uploadedFiles);
   const fd = buildPropertyFormData(payloadWithoutNewImages);

   const res = await fetch(`/api/crm/properties/${id}`, {
      method: 'PATCH',
      body: fd,
   });

   if (!res.ok) {
      const text = await res.text();
      const error = new Error(text || 'Помилка оновлення обʼєкта');
      error.status = res.status;
      throw error;
   }

   const updated = await res.json();
   await uploadPropertyImageBatches(id, fileImages, uploadedFiles);
   return updated;
}
