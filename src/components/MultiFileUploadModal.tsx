import React, { useState, useRef, useEffect } from 'react';
import { X, Upload, Trash2, Plus, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { Product } from '../types';
import { setSuppressFullReload } from '../lib/hmrUploadGuard';

interface MultiFileUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  mode: 'create_product' | 'add_to_product';
  targetProduct?: Product | null;
  onUploadSuccess: (product: Product) => void;
}

type FileStatus = 'pending' | 'uploading' | 'done' | 'error';

interface UploadItem {
  file: File;
  previewUrl: string;
  progress: number; // 0-100
  status: FileStatus;
  error?: string;
}

// Uploads a single file to the given product's upload endpoint via XHR so we
// get real byte-level progress events (fetch doesn't expose upload progress
// reliably across browsers).
const uploadFileWithProgress = (
  productId: number,
  file: File,
  onProgress: (pct: number) => void
): Promise<{ success: boolean; product?: Product; error?: string }> => {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/products/${productId}/images/upload`);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && data.success) {
          onProgress(100);
          resolve({ success: true, product: data.product });
        } else {
          resolve({ success: false, error: data.error || `Upload failed (${xhr.status})` });
        }
      } catch {
        resolve({ success: false, error: 'Upload failed: invalid server response' });
      }
    };

    xhr.onerror = () => resolve({ success: false, error: 'Network error during upload' });

    const formData = new FormData();
    formData.append('image', file);
    formData.append('source', 'raw_supplier');
    xhr.send(formData);
  });
};

export const MultiFileUploadModal: React.FC<MultiFileUploadModalProps> = ({
  isOpen,
  onClose,
  mode,
  targetProduct,
  onUploadSuccess,
}) => {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The product row created by the first attempt in 'create_product' mode, kept
  // around so a retry re-targets it instead of creating another one each time.
  const [createdProductId, setCreatedProductId] = useState<number | null>(null);

  // Dev-only: a stray file-watcher reload must not abort uploads or wipe the
  // selected file list while this modal is open. See hmrUploadGuard.ts.
  useEffect(() => {
    setSuppressFullReload(isOpen);
    return () => setSuppressFullReload(false);
  }, [isOpen]);

  if (!isOpen) return null;

  // Undoes a 'create_product' attempt that never finished: deletes the
  // just-created product so no half-uploaded product is left behind, then
  // resets local state so the modal is fresh next time it opens.
  const resetState = () => {
    setItems([]);
    setErrorMsg(null);
    setCreatedProductId(null);
  };

  const handleClose = async () => {
    if (isUploading) return;
    if (mode === 'create_product' && createdProductId) {
      try {
        await fetch(`/api/products/${createdProductId}`, { method: 'DELETE' });
      } catch (err) {
        console.error('Failed to clean up incomplete product', err);
      }
    }
    resetState();
    onClose();
  };

  const addFiles = (fileList: FileList) => {
    const filesArray = (Array.from(fileList) as File[]).filter((file) =>
      file.type.startsWith('image/')
    );
    if (filesArray.length === 0) {
      setErrorMsg('Please upload valid image files (JPG, PNG, WEBP).');
      return;
    }
    setErrorMsg(null);
    setItems((prev) => [
      ...prev,
      ...filesArray.map((file) => ({
        file,
        previewUrl: URL.createObjectURL(file),
        progress: 0,
        status: 'pending' as FileStatus,
      })),
    ]);
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      addFiles(e.target.files);
    }
    e.target.value = '';
  };

  const removeFile = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const updateItem = (index: number, patch: Partial<UploadItem>) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) {
      setErrorMsg('Please select at least one image file.');
      return;
    }

    setIsUploading(true);
    setErrorMsg(null);

    try {
      // A product is created by uploading images. It has no id - and therefore no
      // uploads/<id> folder - until the row exists, so insert the bare product
      // first and upload into it. At this stage a product is nothing but an id,
      // so the request carries no body. Reuse the id from a prior attempt on
      // retry rather than creating a second product.
      //
      // The mode decides where the files go, and nothing else does. targetProduct
      // is whichever product happens to be open, which the parent passes in both
      // modes - so consulting it here at all meant "New product" silently uploaded
      // into the open product instead of creating one, whenever a product was open.
      let productId =
        mode === 'create_product' ? createdProductId ?? undefined : targetProduct?.id;

      if (mode === 'create_product' && !productId) {
        const res = await fetch('/api/products', { method: 'POST' });
        const data = await res.json();
        if (!data.success || !data.product) {
          setErrorMsg(data.error || 'Failed to create product.');
          setIsUploading(false);
          return;
        }
        productId = data.product.id;
        setCreatedProductId(productId!);
      }

      if (!productId) {
        setErrorMsg('No target product to upload images to.');
        setIsUploading(false);
        return;
      }

      let latestProduct: Product | undefined;
      let hadError = false;

      // Upload every file in parallel; each gets its own XHR + progress bar.
      // Files already uploaded successfully on a prior attempt are skipped so
      // retrying doesn't re-upload (and duplicate) them.
      await Promise.all(
        items.map((item, index) => {
          if (item.status === 'done') return Promise.resolve();
          updateItem(index, { status: 'uploading', progress: 0 });
          return uploadFileWithProgress(productId!, item.file, (pct) =>
            updateItem(index, { progress: pct })
          ).then((result) => {
            if (result.success && result.product) {
              latestProduct = result.product;
              updateItem(index, { status: 'done', progress: 100 });
            } else {
              hadError = true;
              updateItem(index, { status: 'error', error: result.error });
            }
          });
        })
      );

      if (latestProduct) {
        onUploadSuccess(latestProduct);
      }

      // Identification runs only when an upload creates a product, and only once
      // every file has landed - the job needs an image to look at. Adding images
      // to an existing product deliberately does not re-trigger it.
      if (mode === 'create_product' && !hadError) {
        try {
          await fetch(`/api/products/${productId}/jobs`, { method: 'POST' });
        } catch (err) {
          // The upload itself succeeded; a failed trigger just means no auto-name.
          console.error('Failed to start identification job', err);
        }
      }

      if (!hadError) {
        resetState();
        onClose();
      } else {
        setErrorMsg('Some images failed to upload.');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'An error occurred while uploading files.');
    } finally {
      setIsUploading(false);
    }
  };

  const isCreate = mode === 'create_product';
  const modalTitle = isCreate
    ? 'Import New Product via Supplier Images'
    : `Upload Images for ${targetProduct?.title?.trim() || `Product #${targetProduct?.id}`}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">

        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center justify-center">
              <Upload className="w-4 h-4 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white leading-tight">
                {modalTitle}
              </h3>
              <p className="text-xs text-slate-300">
                {isCreate
                  ? 'Select supplier raw images to create a new product entry'
                  : 'Add additional supplier raw images to this product'}
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={isUploading}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body. Split into a scrollable content area and a footer that
            stays pinned outside the scroll - otherwise a long file list (or a
            failed upload's error banner) pushes the Retry/Cancel buttons below
            the fold, taller than the viewport should let this modal get. */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">

          {/* Drag and Drop Zone */}
          <div
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
            onClick={() => !isUploading && fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
              dragActive
                ? 'border-indigo-500 bg-indigo-50/60'
                : 'border-slate-200 hover:border-indigo-300 bg-slate-50/50 hover:bg-slate-50'
            } ${isUploading ? 'pointer-events-none opacity-60' : ''}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
            />

            <div className="w-12 h-12 mx-auto rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mb-2 shadow-2xs">
              <Upload className="w-6 h-6" />
            </div>
            <p className="text-xs font-semibold text-slate-800">
              Drag & drop supplier images here, or <span className="text-indigo-600 underline">browse files</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              Supports JPG, PNG, WEBP (Select multiple images)
            </p>
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
              {errorMsg}
            </div>
          )}

          {/* Selected Files List Preview + per-file progress */}
          {items.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Selected Images ({items.length})
                </span>
                {!isUploading && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs text-indigo-600 hover:text-indigo-700 font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add more
                  </button>
                )}
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto p-1">
                {items.map((item, idx) => (
                  <div
                    key={idx}
                    className="relative rounded-xl border border-slate-200 bg-slate-50 overflow-hidden p-2 flex items-center gap-2.5"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.file.name}
                      className="w-10 h-10 object-cover rounded-lg border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-medium text-slate-800 truncate">
                          {item.file.name}
                        </p>
                        <span className="text-[10px] text-slate-400 shrink-0">
                          {(item.file.size / 1024).toFixed(0)} KB
                        </span>
                      </div>

                      {/* Progress bar */}
                      <div className="mt-1.5 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-150 ${
                            item.status === 'error' ? 'bg-red-500' : 'bg-indigo-500'
                          }`}
                          style={{ width: `${item.status === 'pending' ? 0 : item.progress}%` }}
                        />
                      </div>

                      <p className="mt-1 text-[10px] text-slate-400">
                        {item.status === 'pending' && 'Waiting to upload…'}
                        {item.status === 'uploading' && `Uploading… ${item.progress}%`}
                        {item.status === 'done' && 'Uploaded'}
                        {item.status === 'error' && (item.error || 'Upload failed')}
                      </p>
                    </div>

                    <div className="shrink-0">
                      {item.status === 'uploading' && (
                        <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />
                      )}
                      {item.status === 'done' && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      )}
                      {item.status === 'error' && (
                        <AlertCircle className="w-4 h-4 text-red-500" />
                      )}
                      {item.status === 'pending' && !isUploading && (
                        <button
                          type="button"
                          onClick={() => removeFile(idx)}
                          className="p-1 text-slate-400 hover:text-red-600 rounded hover:bg-slate-200 transition-colors"
                          title="Remove file"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          </div>

          {/* Action Footer - pinned outside the scroll area so Retry/Cancel
              are always reachable without scrolling. */}
          <div className="p-5 pt-3 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0 bg-white">
            <button
              type="button"
              onClick={handleClose}
              disabled={isUploading}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={isUploading || items.length === 0}
              className={`px-5 py-2 text-xs font-semibold text-white rounded-xl transition-colors shadow-xs flex items-center gap-2 disabled:opacity-50 ${
                items.length > 0 && !isUploading
                  ? 'bg-indigo-600 hover:bg-indigo-700 animate-glow-pulse'
                  : 'bg-slate-900 hover:bg-slate-800'
              }`}
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Uploading {items.filter((i) => i.status === 'done').length}/{items.length}...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-indigo-400" />
                  {errorMsg
                    ? 'Retry'
                    : isCreate
                    ? `Upload & Create Product (${items.length})`
                    : `Upload Images (${items.length})`}
                </>
              )}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
};
