import React, { useState, useRef, useEffect, useMemo } from 'react';
import { X, Upload, Trash2, Plus, Loader2, CheckCircle2, AlertCircle, Hash, Film } from 'lucide-react';
import { Product, ProductSummary } from '../types';
import { setSuppressFullReload } from '../lib/hmrUploadGuard';
// Which video formats are uploadable. The same list the server enforces, so a
// file the picker accepts is never rejected after it has finished uploading.
import { VIDEO_ACCEPT, VIDEO_FORMAT_LIST, isSupportedVideo } from '../lib/media';
import { extractVideoPoster } from '../lib/videoPoster';
// Supplier images are named after the product id ("95 (3).png"), which is what
// decides the id of the product this upload creates. See supplierFilename.ts.
import { parseProductIdFromFilename, resolveProductId } from '../lib/supplierFilename';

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
  /** Videos preview in a <video> and upload as 'raw_video' rows server-side. */
  isVideo: boolean;
  progress: number; // 0-100
  status: FileStatus;
  error?: string;
}

// Uploads a single file to the given product's upload endpoint via XHR so we
// get real byte-level progress events (fetch doesn't expose upload progress
// reliably across browsers).
//
// `extras` carries the poster frame and dimensions on a video upload - see
// videoPoster.ts for why the frame is extracted here rather than server-side.
const uploadFileWithProgress = (
  productId: number,
  file: File,
  extras: Record<string, string | File>,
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
    // Text parts first, so they are already parsed by the time the server's
    // file filter sees the parts that follow them.
    formData.append('source', 'raw_supplier');
    for (const [key, value] of Object.entries(extras)) {
      if (typeof value === 'string') formData.append(key, value);
    }
    formData.append('image', file);
    for (const [key, value] of Object.entries(extras)) {
      if (typeof value !== 'string') formData.append(key, value, value.name);
    }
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
  // The product already occupying the id these filenames point at, if any.
  const [existingProduct, setExistingProduct] = useState<ProductSummary | null>(null);
  const [isCheckingId, setIsCheckingId] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);

  const isCreate = mode === 'create_product';

  // Which product these files belong to, read out of their names. Only
  // meaningful when creating - adding images to an open product uploads into
  // that product whatever the files happen to be called.
  const resolution = useMemo(
    () => resolveProductId(items.map((item) => item.file.name)),
    [items]
  );
  const detectedId = isCreate && resolution.status === 'ok' ? resolution.productId : null;

  // Dev-only: a stray file-watcher reload must not abort uploads or wipe the
  // selected file list while this modal is open. See hmrUploadGuard.ts.
  useEffect(() => {
    setSuppressFullReload(isOpen);
    return () => setSuppressFullReload(false);
  }, [isOpen]);

  // Ask the server whether that id is taken, as soon as the files are chosen -
  // the point is to warn before a long upload, not after it.
  useEffect(() => {
    // Nothing to check until the batch resolves to a single id. A retry
    // re-targets the product this modal created moments ago, which exists by
    // definition and is not a clash.
    if (detectedId === null || detectedId === createdProductId) {
      setExistingProduct(null);
      setCheckFailed(false);
      return;
    }

    let cancelled = false;
    setIsCheckingId(true);
    setCheckFailed(false);

    fetch(`/api/products/${detectedId}/exists`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        setExistingProduct(data.success && data.exists ? data.product : null);
      })
      .catch(() => {
        if (cancelled) return;
        // A check that did not run is not a free id. Say so and let the upload
        // proceed - POST /api/products still 409s on the duplicate key.
        setExistingProduct(null);
        setCheckFailed(true);
      })
      .finally(() => {
        if (!cancelled) setIsCheckingId(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detectedId, createdProductId]);

  if (!isOpen) return null;

  // Undoes a 'create_product' attempt that never finished: deletes the
  // just-created product so no half-uploaded product is left behind, then
  // resets local state so the modal is fresh next time it opens.
  const resetState = () => {
    // Object URLs pin the file's bytes in memory until they are revoked, which
    // is a rounding error for a photo and hundreds of megabytes for a handful
    // of videos.
    setItems((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    setErrorMsg(null);
    setCreatedProductId(null);
    setExistingProduct(null);
    setCheckFailed(false);
  };

  // Why this batch cannot be uploaded, or null when it can. Only 'create_product'
  // takes an id from the filenames, so only it can be blocked by them.
  type Blocker =
    | { kind: 'no_id' }
    | { kind: 'conflict'; ids: number[] }
    | { kind: 'exists'; product: ProductSummary };

  const blocker: Blocker | null =
    !isCreate || items.length === 0
      ? null
      : resolution.status === 'none'
      ? { kind: 'no_id' }
      : resolution.status === 'conflict'
      ? { kind: 'conflict', ids: resolution.ids }
      : existingProduct
      ? { kind: 'exists', product: existingProduct }
      : null;

  const canUpload = items.length > 0 && !isUploading && !isCheckingId && !blocker;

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
    const filesArray = (Array.from(fileList) as File[]).filter(
      (file) => file.type.startsWith('image/') || isSupportedVideo(file.name)
    );
    if (filesArray.length === 0) {
      setErrorMsg(
        `Please upload images (JPG, PNG, WEBP) or videos (${VIDEO_FORMAT_LIST}).`
      );
      return;
    }
    setErrorMsg(null);
    setItems((prev) => [
      ...prev,
      ...filesArray.map((file) => ({
        file,
        previewUrl: URL.createObjectURL(file),
        isVideo: isSupportedVideo(file.name),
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
    setItems((prev) => {
      const removed = prev[index];
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  /** "480 KB" / "142.6 MB" - a video in KB is a number nobody can read. */
  const formatSize = (bytes: number): string =>
    bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${(bytes / 1024).toFixed(0)} KB`;

  const updateItem = (index: number, patch: Partial<UploadItem>) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) {
      setErrorMsg('Please select at least one image file.');
      return;
    }
    // The submit button is disabled while blocked, but Enter in the form is not.
    if (blocker || isCheckingId) return;

    setIsUploading(true);
    setErrorMsg(null);

    try {
      // A product is created by uploading images. It has no id - and therefore no
      // uploads/<id> folder - until the row exists, so insert the bare product
      // first and upload into it. Reuse the id from a prior attempt on retry
      // rather than creating a second product.
      //
      // The mode decides where the files go, and nothing else does. targetProduct
      // is whichever product happens to be open, which the parent passes in both
      // modes - so consulting it here at all meant "New product" silently uploaded
      // into the open product instead of creating one, whenever a product was open.
      //
      // The id itself is no longer the database's to choose when creating: it
      // comes from the supplier's filenames, so uploads/95/ holds product 95 and
      // re-importing the same folder collides instead of quietly making a
      // second copy of the product.
      let productId = isCreate ? createdProductId ?? detectedId ?? undefined : targetProduct?.id;

      if (isCreate && !createdProductId) {
        const res = await fetch('/api/products', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: detectedId }),
        });
        const data = await res.json();
        if (!data.success || !data.product) {
          // 409 means the id got taken between the pre-flight check and now
          // (another tab, or a check that never ran). Pull the product in so the
          // user sees which one it clashes with, not just a sentence.
          if (res.status === 409 && detectedId !== null) {
            await fetch(`/api/products/${detectedId}/exists`)
              .then((r) => r.json())
              .then((d) => {
                if (d.success && d.exists) setExistingProduct(d.product);
              })
              .catch(() => {});
          }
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
        items.map(async (item, index) => {
          if (item.status === 'done') return;
          updateItem(index, { status: 'uploading', progress: 0 });

          // A video's key frame is grabbed here, in the browser, and uploaded
          // with it - the server has no ffmpeg to fall back on in production.
          // A failure is silent: the video still uploads, just without a still.
          const extras: Record<string, string | File> = {};
          if (item.isVideo) {
            const poster = await extractVideoPoster(item.file);
            if (poster) {
              extras.poster = poster.file;
              extras.videoWidth = String(poster.width);
              extras.videoHeight = String(poster.height);
            }
          }

          const result = await uploadFileWithProgress(
            productId!,
            item.file,
            extras,
            (pct) => updateItem(index, { progress: pct })
          );

          if (result.success && result.product) {
            latestProduct = result.product;
            updateItem(index, { status: 'done', progress: 100 });
          } else {
            hadError = true;
            updateItem(index, { status: 'error', error: result.error });
          }
        })
      );

      if (latestProduct) {
        onUploadSuccess(latestProduct);
      }

      // TEMPORARILY DISABLED - auto-run on product creation.
      //
      // Creating a product no longer starts an enrichment run by itself; use the
      // Run button on the product to start one. Flip this back to true to restore
      // the old behaviour - nothing else was changed, and the Run button calls the
      // very same endpoint, so the path stays exercised meanwhile.
      const AUTO_RUN_ON_CREATE = false;

      // Identification runs only when an upload creates a product, and only once
      // every file has landed - the job needs an image to look at. Adding images
      // to an existing product deliberately does not re-trigger it.
      if (AUTO_RUN_ON_CREATE && mode === 'create_product' && !hadError) {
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

  const modalTitle = isCreate
    ? detectedId !== null
      ? `Import Product #${detectedId} via Supplier Images`
      : 'Import New Product via Supplier Images'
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
              accept={`image/*,${VIDEO_ACCEPT}`}
              onChange={handleFileChange}
              className="hidden"
            />

            <div className="w-12 h-12 mx-auto rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mb-2 shadow-2xs">
              <Upload className="w-6 h-6" />
            </div>
            <p className="text-xs font-semibold text-slate-800">
              Drag & drop supplier images or videos here, or <span className="text-indigo-600 underline">browse files</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              JPG, PNG, WEBP and {VIDEO_FORMAT_LIST} (select several at once)
            </p>
            {/* Said up front rather than discovered after a run produces
                nothing: a video is stored, shown and playable, but no AI stage
                can read it. */}
            <p className="text-[11px] text-slate-400 mt-0.5">
              Videos are tagged VIDEO and skipped by the AI pipeline
            </p>
            {isCreate && (
              <p className="text-[11px] text-slate-400 mt-0.5">
                Named after the product id — “95.png”, “95 (3).png”
              </p>
            )}
          </div>

          {/* Which product these filenames point at. The id is read from the
              names ("95 (3).png" -> product 95), so the user has to be able to
              see what was read before committing to an upload. */}
          {isCreate && items.length > 0 && (
            <>
              {isCheckingId && (
                <div className="p-3 bg-slate-50 border border-slate-200 text-slate-600 text-xs rounded-xl flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  Checking whether product #{detectedId} already exists…
                </div>
              )}

              {!isCheckingId && blocker?.kind === 'exists' && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
                    <div className="min-w-0">
                      <p className="font-semibold">
                        Product #{blocker.product.id} already exists.
                      </p>
                      <p className="mt-0.5 text-red-600/90">
                        These filenames belong to a product that is already in the
                        catalog, so importing them again would duplicate it. Open
                        that product and use “Upload Images” if you meant to add
                        to it.
                      </p>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-2 p-2 bg-white/70 border border-red-200 rounded-lg">
                    {blocker.product.coverImage ? (
                      <img
                        src={blocker.product.coverImage.thumbUrl}
                        alt=""
                        className="w-8 h-8 object-cover rounded-md border border-red-200 shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-md border border-red-200 bg-red-100/60 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-slate-800 truncate">
                        {blocker.product.title?.trim() ||
                          blocker.product.titleHe?.trim() ||
                          'Untitled product'}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {blocker.product.imageCount} image
                        {blocker.product.imageCount === 1 ? '' : 's'} already uploaded
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {blocker?.kind === 'conflict' && (
                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
                  <div>
                    <p className="font-semibold">
                      These files name {blocker.ids.length} different products (
                      {blocker.ids.map((id) => `#${id}`).join(', ')}).
                    </p>
                    <p className="mt-0.5 text-amber-700/90">
                      One import creates one product. Upload each product’s images
                      separately.
                    </p>
                  </div>
                </div>
              )}

              {blocker?.kind === 'no_id' && (
                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
                  <div>
                    <p className="font-semibold">No product id in these filenames.</p>
                    <p className="mt-0.5 text-amber-700/90">
                      Supplier images are named after the product id — “95.png” or
                      “95 (3).png”. At least one file in the batch has to be.
                    </p>
                  </div>
                </div>
              )}

              {!isCheckingId && !blocker && detectedId !== null && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-px" />
                  <div>
                    <p className="font-semibold">Will be imported as product #{detectedId}.</p>
                    <p className="mt-0.5 text-emerald-700/90">
                      {checkFailed
                        ? 'That id looks free, but the check could not reach the server — the upload will be refused if it turns out to be taken.'
                        : 'That id is free. All selected files land on this product.'}
                    </p>
                  </div>
                </div>
              )}
            </>
          )}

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
                  Selected Files ({items.length})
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
                    {/* preload="metadata" so the row shows the opening frame
                        without pulling the whole clip down just to preview it. */}
                    {item.isVideo ? (
                      <video
                        src={item.previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className="w-10 h-10 object-cover rounded-lg border border-slate-200 shrink-0 bg-slate-900"
                      />
                    ) : (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="w-10 h-10 object-cover rounded-lg border border-slate-200 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-medium text-slate-800 truncate">
                          {item.file.name}
                        </p>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.isVideo && (
                            <span className="text-[10px] font-semibold rounded px-1 py-px flex items-center gap-0.5 border text-rose-700 bg-rose-50 border-rose-200">
                              <Film className="w-2.5 h-2.5" />
                              video
                            </span>
                          )}
                          {/* Per file, so a name the rule does not recognise is
                              visible at a glance rather than only in the banner. */}
                          {isCreate &&
                            (() => {
                              const fileId = parseProductIdFromFilename(item.file.name);
                              return fileId === null ? (
                                <span className="text-[10px] text-slate-400 border border-slate-200 rounded px-1 py-px">
                                  no id
                                </span>
                              ) : (
                                <span
                                  className={`text-[10px] font-semibold rounded px-1 py-px flex items-center border ${
                                    detectedId !== null && fileId !== detectedId
                                      ? 'text-amber-700 bg-amber-50 border-amber-200'
                                      : 'text-indigo-700 bg-indigo-50 border-indigo-200'
                                  }`}
                                >
                                  <Hash className="w-2.5 h-2.5" />
                                  {fileId}
                                </span>
                              );
                            })()}
                          <span className="text-[10px] text-slate-400">
                            {formatSize(item.file.size)}
                          </span>
                        </div>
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
              disabled={!canUpload}
              title={
                blocker?.kind === 'exists'
                  ? `Product #${blocker.product.id} already exists`
                  : blocker?.kind === 'conflict'
                  ? 'These files belong to more than one product'
                  : blocker?.kind === 'no_id'
                  ? 'No product id found in these filenames'
                  : undefined
              }
              className={`px-5 py-2 text-xs font-semibold text-white rounded-xl transition-colors shadow-xs flex items-center gap-2 disabled:opacity-50 ${
                canUpload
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
                    ? detectedId !== null && !blocker
                      ? `Upload & Create Product #${detectedId} (${items.length})`
                      : `Upload & Create Product (${items.length})`
                    : `Upload Files (${items.length})`}
                </>
              )}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
};
