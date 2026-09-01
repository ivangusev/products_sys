import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { 
  Sparkles, 
  Zap, 
  CheckCircle2, 
  Download, 
  Wand2, 
  Trash2,
  Layers,
  Image as ImageIcon, 
  Sliders, 
  Send, 
  Code, 
  FileText, 
  Tag, 
  Palette, 
  Ruler, 
  DollarSign, 
  Loader2, 
  Check, 
  Play,
  Star, 
  Eye, 
  Grid,
  Info,
  ExternalLink,
  ChevronRight,
  Filter,
  Upload,
  Clock,
  Coins,
  AlertCircle,
  RotateCw,
  X,
  ArrowUp,
  Film,
  ChevronDown
} from 'lucide-react';
import {
  Product,
  ProductImage,
  ImageSource,
  isJobActive,
  isPipelineInput,
  KIND_LABELS,
  STAGE_LABELS,
  JobRun,
  WARNABLE_STEPS,
  JOB_RESEARCH,
  JOB_ENHANCE,
  JOB_GENERATE,
  JOB_NAS_BANNER,
  JOB_DELIVER,
  DeliveryStatus,
  DELIVERY_STATUS_LABELS,
  WpSite,
  isSiteDeliverable,
  isDeliveryFinished,
} from '../types';
import { deriveFeaturedImage } from '../lib/featuredImage';
import {
  MAX_DELIVERED_IMAGES,
  bannerImage as deliveryBannerImage,
  primaryVideo as deliveryPrimaryVideo,
} from '../lib/delivery';
import { ImageImproveModal } from './ImageImproveModal';
import { ImageLightbox } from './ImageLightbox';

interface ProductWorkspaceProps {
  product: Product | null;
  /** True while the full product (all images) is being fetched for a
   *  selection that isn't loaded yet - distinct from `product` being null
   *  because nothing is selected at all. */
  isLoadingProduct?: boolean;
  /** Why the selected product could not be loaded, if it couldn't. */
  productLoadError?: string | null;
  onRetryLoadProduct?: () => void;
  onUpdateProduct: (updated: Product) => void;
  /** Replaces a product with the copy the server returned. */
  onApplyProduct: (product: Product) => void;
  /** Starts a run - the whole pipeline, or one step of it. Resolves to an error
   *  message, or null on success. */
  onRunJob: (productId: number, run?: JobRun) => Promise<string | null>;
  onStopJob: (jobId: number) => Promise<string | null>;
  onOpenUploadModal?: () => void;
  onRequestDeleteProduct?: (product: Product) => void;
  /** Every configured store. Managed in System Settings > WooCommerce.
   *  Optional with an empty default: the store list arrives from its own fetch,
   *  so a render before it lands must show "no store ready", not crash. */
  sites?: WpSite[];
}

// DEFERRED: everything the database does not store yet is disabled rather than
// deleted, so the layout stays intact for when these are built out. Grep DEFERRED.
const DEFERRED_TITLE = 'Not available yet - this data is not stored in the database';

export const ProductWorkspace: React.FC<ProductWorkspaceProps> = ({
  product,
  isLoadingProduct,
  productLoadError,
  onRetryLoadProduct,
  onUpdateProduct,
  onApplyProduct,
  onRunJob,
  onStopJob,
  onOpenUploadModal,
  onRequestDeleteProduct,
  sites = [],
}) => {
  const [activeTab, setActiveTab] = useState<'images' | 'specs' | 'woocommerce'>('images');
  const [imageFilter, setImageFilter] =
    useState<'all' | 'final' | 'raw' | 'ai' | 'banner'>('all');
  const [isZipping, setIsZipping] = useState(false);
  const [jobActionError, setJobActionError] = useState<string | null>(null);
  // Why the 1+1 switch would not move, if it would not. Kept apart from
  // jobActionError so a failed toggle does not read as a failed run.
  const [dealError, setDealError] = useState<string | null>(null);
  const [isSavingDeal, setIsSavingDeal] = useState(false);
  // True from the click until the server has accepted (or refused) a run.
  const [isStartingRun, setIsStartingRun] = useState(false);
  const [isStartingDelivery, setIsStartingDelivery] = useState(false);
  // Why a delivery could not be *started*. Failures of a delivery that did start
  // live on product.delivery, which survives a reload; this does not need to.
  const [deliveryError, setDeliveryError] = useState<string | null>(null);

  // Scroll-to-top button for this tab's own scroll container (the <main>
  // below, not the window) - the product page can run long once a product
  // has many images.
  const mainRef = useRef<HTMLElement>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const scrollToTop = () => mainRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

  // Manual, per-image "Improve Image" - unrelated to the enrichment job above.
  const [improveTarget, setImproveTarget] = useState<ProductImage | null>(null);
  // Survives the modal being closed mid-edit, which is the whole point of it.
  const [improveError, setImproveError] = useState<string | null>(null);
  // Which images have an edit in flight. Held here rather than in the modal so
  // closing it does not take the only sign that something is still happening -
  // the request runs to completion either way, and the grid keeps saying so.
  const [improvingIds, setImprovingIds] = useState<number[]>([]);

  // Click-to-enlarge lightbox for the image grid.
  const [lightboxTarget, setLightboxTarget] = useState<ProductImage | null>(null);

  // DEFERRED: state for the colour/size editors on the (disabled) Specs tab.
  const [newColorName, setNewColorName] = useState('');
  const [newColorHex, setNewColorHex] = useState('#3b82f6');
  const [newSizeInput, setNewSizeInput] = useState('');

  // The product's job. A product only ever has one active at a time.
  const job = product?.job ?? null;
  const isJobRunning = isJobActive(job);

  /**
   * Which steps of the tracker a running job belongs to.
   *
   * By type rather than by stage, because a single-step run reports the same
   * stage name the full run does - the banner run reports 'generate' like the
   * mix does. The full run is the one case with no type of its own to go on, so
   * there its stage is what says where it has got to.
   *
   * More than one at a time only in a full run, which researches the product
   * while it is already redrawing the supplier photos.
   */
  const activeSteps: JobRun[] = (() => {
    if (!isJobRunning) return [];
    switch (job?.type) {
      // A delivery runs through the same queue but is not a step of the
      // pipeline. Without this it would fall to the default below and light up
      // Research, which is not what is happening.
      case JOB_DELIVER:
        return [];
      case JOB_RESEARCH:
        return ['research'];
      case JOB_ENHANCE:
        return ['enhance'];
      case JOB_GENERATE:
        return ['generate'];
      case JOB_NAS_BANNER:
        return ['banner'];
      default:
        // A queued full run has no stage yet, and it starts with research.
        if (job?.stage === 'generate') return ['generate'];
        if (job?.stage !== 'enhance') return ['research'];
        // Enhancement owns the counter for as long as it runs, so the stage
        // says nothing about whether research is still out alongside it. What
        // says so is whether research has written its answers down yet.
        return product?.research ? ['enhance'] : ['research', 'enhance'];
    }
  })();

  /** What to call the running step when explaining why the others are blocked. */
  const RUN_LABELS: Record<JobRun, string> = {
    all: 'The full run',
    research: 'Research',
    enhance: 'Photo enhancement',
    generate: 'Image generation',
    banner: 'The banner run',
  };
  // Two steps at once is the full run and nothing else, so name it as one thing
  // rather than picking whichever of them to speak for the other.
  const activeLabel =
    activeSteps.length > 1
      ? RUN_LABELS.all
      : activeSteps.length === 1
        ? RUN_LABELS[activeSteps[0]]
        : job?.type === JOB_DELIVER
          ? 'The delivery'
          : 'A run';

  /**
   * The step whose node carries the progress line.
   *
   * The job reports one stage at a time, so with two steps live only one of them
   * has a count to show - the later of the pair, since research reports its
   * stage once at the start and then leaves the counter to enhancement.
   */
  const counterStep: JobRun | null = activeSteps[activeSteps.length - 1] ?? null;

  // "Verifying 2 of 5" rather than an undifferentiated spinner - a full run takes
  // minutes, so which stage it is on is the only useful progress signal there is.
  const stageLabel = (() => {
    if (!job?.stage) return null;
    const base = STAGE_LABELS[job.stage] ?? job.stage;
    return job.stageTotal > 0 ? `${base} ${job.stageIndex}/${job.stageTotal}` : base;
  })();

  // The Run button runs everything; each tracker step runs only itself.
  //
  // isStartingRun closes the window between the click and the job's first event
  // arriving: until the server has answered, `job` is still whatever it was, so
  // without this every other step is briefly clickable and the second click gets
  // a 409 back from the server instead of being prevented.
  const handleRun = async (run: JobRun = 'all') => {
    if (!product || isStartingRun) return;
    setIsStartingRun(true);
    try {
      setJobActionError(await onRunJob(product.id, run));
    } finally {
      setIsStartingRun(false);
    }
  };

  // A job is under way, or about to be: nothing else may be started.
  const isRunBlocked = isJobRunning || isStartingRun;

  const isDeal = product?.dealOnePlusOne ?? false;

  /**
   * Turns the 1+1 deal on or off.
   *
   * Saved to the product rather than held on screen, because it is a fact about
   * the product and not a setting for one run: it renames the product - the
   * Hebrew name gains the offer on the end of it - and every entry into the
   * pipeline reads it back off the product row. That is what makes the banner
   * step of the tracker draw the deal without being passed anything, and what
   * makes the switch still be where the user left it after a reload.
   *
   * Blocked while a job runs: that job has already read the flag, and the name
   * it is writing images and alt text against is the one this would change.
   */
  const handleToggleDeal = async () => {
    if (!product || isSavingDeal || isRunBlocked) return;
    setIsSavingDeal(true);
    setDealError(null);
    try {
      const res = await fetch(`/api/products/${product.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dealOnePlusOne: !product.dealOnePlusOne }),
      });
      const data = await res.json();
      if (data.success && data.product) onApplyProduct(data.product);
      else setDealError(data.error || 'Could not change the 1+1 deal.');
    } catch (e) {
      console.error('Failed to toggle the 1+1 deal', e);
      setDealError('Could not reach the server.');
    } finally {
      setIsSavingDeal(false);
    }
  };

  // Which store this product would be delivered to.
  //
  // The user's pick for this product wins; otherwise the store it last went to,
  // which is the one a "Deliver Again" almost always means; otherwise the
  // default. Only stores that could actually accept a delivery are offered - a
  // disabled one, or one with no password, would fail at the first call.
  const deliverableSites = useMemo(() => sites.filter(isSiteDeliverable), [sites]);

  const [pickedSiteId, setPickedSiteId] = useState<number | null>(null);
  const [isSitePickerOpen, setIsSitePickerOpen] = useState(false);

  // A pick belongs to the product it was made on, not to the workspace.
  //
  // Optional chaining throughout this block: these hooks run on every render,
  // including the ones where nothing is selected and `product` is null - the
  // early return for that case is further down, and hooks cannot sit behind it.
  useEffect(() => {
    setPickedSiteId(null);
    setIsSitePickerOpen(false);
  }, [product?.id]);

  const targetSite = useMemo(() => {
    const byId = (id: number | null | undefined) =>
      id == null ? undefined : deliverableSites.find((s) => s.id === id);
    return (
      byId(pickedSiteId) ??
      byId(product?.delivery?.siteId) ??
      deliverableSites.find((s) => s.isDefault) ??
      deliverableSites[0] ??
      null
    );
  }, [deliverableSites, pickedSiteId, product?.delivery?.siteId]);

  // A delivery is a job like any other, so it blocks - and is blocked by - a
  // pipeline run. Read off the job rather than kept in state, so it stays true
  // across a reload and in a second tab watching the same product.
  const isDelivering =
    (isJobRunning && job?.type === JOB_DELIVER) || isStartingDelivery;

  const handleStop = async () => {
    if (!job) return;
    setJobActionError(await onStopJob(job.id));
  };

  // Publishes the product and its final set to the store. The work happens in a
  // background job; this only starts it, and progress arrives over SSE like any
  // other job's does.
  const handleDeliverToWoo = async () => {
    if (!product || isStartingDelivery || isRunBlocked || !targetSite) return;
    setIsStartingDelivery(true);
    setDeliveryError(null);
    setIsSitePickerOpen(false);
    try {
      const res = await fetch(`/api/products/${product.id}/deliver`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: targetSite.id }),
      });
      const data = await res.json();
      if (!data.success) {
        setDeliveryError(data.error || 'Could not start the delivery.');
        return;
      }
      if (data.product) onApplyProduct(data.product);
    } catch (e) {
      setDeliveryError('Could not reach the server to start the delivery.');
    } finally {
      setIsStartingDelivery(false);
    }
  };

  // DEFERRED: the remaining pipeline routes return 501, so these never run. They
  // are kept as inert stubs so the surrounding layout still renders.
  const noop = () => {};
  const handleAddColor = noop;
  const handleRemoveColor = (_id: string) => {};
  const handleAddSize = noop;
  const handleRemoveSize = (_sz: string) => {};
  const handleDimensionChange = (_key: string, _value: number) => {};
  const onOpenImproveModal = (img: ProductImage) => setImproveTarget(img);

  // Sends the image + the user's own prompt to the LLM to edit it. Distinct
  // from the "identify & enhance by GPT" pipeline above - this only ever
  // touches the one image the user picked, using their own instruction.
  const handleImproveImage = async (imageId: number, prompt: string) => {
    if (!product) return;
    setImproveError(null);
    setImprovingIds((ids) => [...ids, imageId]);

    try {
      const res = await fetch(`/api/products/${product.id}/images/${imageId}/improve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!data.success || !data.product) {
        const message = data.error || 'Failed to improve image.';
        // Recorded here as well as thrown: the modal can be closed while this is
        // still running, and it is the only thing that would otherwise show the
        // failure. Without this the edit would just appear not to have happened.
        setImproveError(message);
        throw new Error(message);
      }
      onApplyProduct(data.product);

      // The result is a NEW image and the original stays put, so the card the
      // user acted on does not move - but the new one can land in a tab they are
      // not looking at. An improved supplier photo is AI-edited, and the Raw tab
      // is defined by that very distinction, so the edit would appear to have
      // done nothing. Follow it instead.
      //
      // The id comes from the response: it is the improved image, not the one the
      // request named, and nothing in the product itself identifies it.
      const improved = (data.product.images as ProductImage[]).find(
        (i) => i.id === data.imageId
      );
      if (improved && !(FILTERS[imageFilter] ?? FILTERS.all)(improved)) {
        setImageFilter('all');
      }
    } catch (err: any) {
      // Catches the network case, which never reached the branch above and would
      // otherwise leave nothing on screen once the modal is closed. Only fills
      // in when nothing more specific was recorded, so the server's own message
      // still wins when there was one.
      setImproveError((prev) => prev ?? (err?.message || 'Could not improve the image.'));
      throw err;
    } finally {
      setImprovingIds((ids) => ids.filter((id) => id !== imageId));
    }
  };

  if (!product) {
    // A product is selected (by URL or sidebar click) and its detail hasn't
    // arrived yet - distinct from nothing being selected at all, so this
    // doesn't flash the "Add a New Product" empty state on every navigation.
    if (isLoadingProduct) {
      return (
        <main className="flex-1 bg-slate-50 flex items-center justify-center p-8">
          <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
        </main>
      );
    }

    // The load failed. Saying so beats the "Add a New Product" empty state,
    // which would read as "this product is gone" for what is usually a
    // temporary server or network problem.
    if (productLoadError) {
      return (
        <main className="flex-1 bg-slate-50 flex items-center justify-center p-8">
          <div className="max-w-md w-full text-center">
            <div className="bg-white border border-red-200 rounded-3xl p-10 space-y-5 shadow-2xs">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center">
                <AlertCircle className="w-8 h-8 text-red-500 stroke-[1.5]" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-lg font-bold text-slate-800">Could not open this product</h3>
                <p className="text-sm text-slate-500">{productLoadError}</p>
              </div>

              {onRetryLoadProduct && (
                <button
                  onClick={onRetryLoadProduct}
                  className="mx-auto px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 shadow-2xs"
                >
                  <RotateCw className="w-3.5 h-3.5" /> Try again
                </button>
              )}
            </div>
          </div>
        </main>
      );
    }

    return (
      <main className="flex-1 bg-slate-50 flex items-center justify-center p-8">
        <div className="max-w-md w-full text-center">
          <div className="bg-white border border-dashed border-slate-300 rounded-3xl p-10 space-y-5 shadow-2xs">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center">
              <Layers className="w-8 h-8 text-indigo-500 stroke-[1.5]" />
            </div>

            <div className="space-y-1.5">
              <h3 className="text-lg font-bold text-slate-800">Add a New Product</h3>
              <p className="text-sm text-slate-500">
                Upload supplier images to create a product, or pick an existing product from the catalog on the left.
              </p>
            </div>
          </div>
        </div>
      </main>
    );
  }

  // The real filename on disk. An LLM step will rename these later; until then
  // the stored name is shown as-is rather than derived from title/tags.
  const getImageFileName = (img: ProductImage): string => img.filename;

  // Which sources each filter tab covers, in one place so the tab counts and the
  // grid can never disagree about what a tab means.
  // Everything the supplier sent, videos included - they are raw uploads, and
  // the pill is about provenance, not file type.
  const isSupplierRaw = (img: ProductImage) =>
    img.source === 'raw_supplier' || img.isVideo;

  const FILTERS: Record<string, (img: ProductImage) => boolean> = {
    // Raw uploads are inputs, not output: they drown out the generated assets
    // in the default view, so they only show under their own tab.
    all: (img) => !isSupplierRaw(img),
    final: (img) => img.inFinalSet,
    raw: isSupplierRaw,
    ai: (img) =>
      img.source === 'gpt_enhanced' ||
      img.source === 'gpt_created' ||
      img.source === 'nanobanana',
    // The one banner the BANNER step makes. By kind, not by source: it is a
    // gpt_created image like the rest of the mix, and what sets it apart is what
    // it depicts. Rows made before the kind was renamed are mapped to the current
    // name as they are read, so an old banner lands under this tab too.
    banner: (img) => img.kind === 'nasbanner',
  };

  const countMatching = (key: string) => product.images.filter(FILTERS[key]).length;

  const filteredImages = product.images.filter(FILTERS[imageFilter] ?? FILTERS.all);

  // Raw supplier uploads, videos included, are never deliverables - the star is
  // hidden on them, but the final set is also what the WooCommerce payload and
  // the export packs are built from, so it is filtered rather than trusted.
  const finalSetImages = product.images.filter(
    (img) => img.inFinalSet && img.source !== 'raw_supplier' && !img.isVideo
  );

  // The image WooCommerce leads with - the user's pick, or the one research
  // judged clearest. Derived on every render rather than held in state, so it
  // follows the final set as the user curates it.
  const featuredImage = deriveFeaturedImage(product, finalSetImages);

  const delivery = product.delivery;

  // The two assets that travel as custom fields rather than as gallery entries.
  // Same selectors the server builds the payload from, so the preview below
  // cannot claim something different from what actually gets sent.
  const bannerImage = deliveryBannerImage(product);
  const primaryVideo = deliveryPrimaryVideo(product);

  // What the enrichment run has to work from. A product holding nothing but
  // videos cannot be identified, enhanced or drawn from, so the Run button is
  // gated on this rather than on the raw asset count.
  const pipelineInputCount = product.images.filter(isPipelineInput).length;

  // Toggle Final Set inclusion for a specific image (raw supplier images excluded)
  const handleToggleFinalSet = async (imageId: number) => {
    const targetImg = product.images.find((i) => i.id === imageId);
    if (!targetImg || targetImg.source === 'raw_supplier') return;

    try {
      const res = await fetch(`/api/products/${product.id}/images/${imageId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inFinalSet: !targetImg.inFinalSet }),
      });
      const data = await res.json();
      if (data.success && data.product) onApplyProduct(data.product);
    } catch (e) {
      console.error('Failed to toggle final set', e);
    }
  };

  // Promote one final-set image to featured. Set-only: a product has exactly one,
  // so the way to unset an image is to pick a different one.
  const handleSetFeatured = async (imageId: number) => {
    try {
      const res = await fetch(`/api/products/${product.id}/images/${imageId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isFeatured: true }),
      });
      const data = await res.json();
      if (data.success && data.product) onApplyProduct(data.product);
    } catch (e) {
      console.error('Failed to set featured image', e);
    }
  };

  // Delete image - removes the row and the file on disk.
  const handleDeleteImage = async (imageId: number) => {
    try {
      const res = await fetch(`/api/products/${product.id}/images/${imageId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success && data.product) onApplyProduct(data.product);
    } catch (e) {
      console.error('Failed to delete image', e);
    }
  };

  // Single Image Downloader
  const downloadSingleImage = (url: string, filename: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // Download ZIP of the uploaded files.
  const downloadZipPack = async (onlyFinalSet: boolean) => {
    setIsZipping(true);
    try {
      const zip = new JSZip();
      // "Download All" still excludes the supplier's own uploads — raw photos and
      // videos alike are inputs to the pipeline, not deliverables, so they never
      // belong in an export pack.
      const imagesToDownload = onlyFinalSet
        ? finalSetImages
        : product.images.filter((img) => img.source !== 'raw_supplier' && !img.isVideo);
      const folderName = `product_${product.id}_${onlyFinalSet ? 'FINAL_SET' : 'ALL_IMAGES'}`;
      const folder = zip.folder(folderName);

      for (const img of imagesToDownload) {
        try {
          const resp = await fetch(img.url);
          folder?.file(img.filename, await resp.blob());
        } catch (e) {
          console.warn('Skipped an image while building the zip', e);
        }
      }

      const content = await zip.generateAsync({ type: 'blob' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(content);
      link.download = `${folderName}.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('ZIP generation failed', err);
    } finally {
      setIsZipping(false);
    }
  };

  // DEFERRED: title is the only editable product field with a column behind it,
  // and even that is written by the LLM step rather than here, so this stays local.
  const handleMetadataChange = (field: keyof Product, value: any) => {
    onUpdateProduct({ ...product, [field]: value, updatedAt: new Date().toISOString() });
  };

  // Helper Badge Color for Source.
  //
  // 'normalized' and 'gpt_enhanced' are deliberately distinguishable: both are
  // derived from the same supplier photo, but one preserves the product's real
  // pixels and the other is repainted by the model, and that difference is the
  // whole reason both are kept.
  const BADGE_STYLES: Record<ImageSource, { label: string; className: string }> = {
    raw_supplier: {
      label: 'Supplier Raw',
      className: 'bg-slate-800 text-slate-200',
    },
    // A video is a supplier upload like any raw photo, and reads as one: same
    // badge, same filter pill, same exclusion from the export packs. What sets
    // it apart is carried by the VIDEO tag and the play button on the poster,
    // not by the provenance badge - which would otherwise be answering "where
    // did this come from" with "it is a video".
    raw_video: {
      label: 'Supplier Raw',
      className: 'bg-slate-800 text-slate-200',
    },
    // Legacy: the pipeline no longer produces these, but the enum value and old
    // rows can still exist, so keep a badge rather than rendering nothing.
    normalized: {
      label: 'Optimized',
      className: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    },
    gpt_enhanced: {
      label: 'GPT enhanced',
      className: 'bg-purple-100 text-purple-800 border border-purple-200',
    },
    gpt_created: {
      label: 'GPT created',
      className: 'bg-purple-100 text-purple-800 border border-purple-200',
    },
    nanobanana: {
      label: 'GPT created',
      className: 'bg-purple-100 text-purple-800 border border-purple-200',
    },
    web_sourced: {
      label: 'Google Images',
      className: 'bg-amber-100 text-amber-800 border border-amber-200',
    },
    nasbridge: {
      label: 'NAS',
      className: 'bg-cyan-100 text-cyan-800 border border-cyan-300',
    },
  };

  /**
   * "8.4s" / "1m 12s". Image calls run tens of seconds to minutes, so ms is
   * noise and anything past a minute is easier read split.
   */
  const formatDuration = (ms: number): string => {
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    const seconds = Math.round(ms / 1000);
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  };

  /** "9,180" / "1.24M". Grouped, because these run to five and six figures. */
  const formatTokens = (tokens: number): string =>
    tokens >= 1_000_000
      ? `${(tokens / 1_000_000).toFixed(2)}M`
      : tokens.toLocaleString('en-US');

  const getSourceBadge = (source: ImageSource) => {
    const badge = BADGE_STYLES[source];
    if (!badge) return null;
    return (
      <span
        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shadow-xs ${badge.className}`}
      >
        {badge.label}
      </span>
    );
  };

  return (
    <main
      ref={mainRef}
      onScroll={(e) => setShowScrollTop(e.currentTarget.scrollTop > 400)}
      className="flex-1 bg-slate-50 overflow-y-auto h-full flex flex-col min-w-0 relative"
    >

      {/* Product Top Header Bar */}
      <div className="bg-white border-b border-slate-200 p-4 sm:p-6 shadow-2xs">
        <div className="max-w-6xl mx-auto space-y-4">
          
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            
            <div className="flex items-center gap-3 flex-wrap">
              <div className="min-w-0">
                <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                  {product.title.trim() || 'Pending AI Product Name'}
                </h2>
                {/* The Hebrew name is what actually ships to the Israeli store, so
                    it sits with the title rather than buried in a details tab.
                    dir="rtl" is required - without it punctuation and any latin
                    brand name inside the string render in the wrong order. */}
                {product.titleHe.trim() && (
                  <p
                    dir="rtl"
                    lang="he"
                    className="text-sm font-semibold text-slate-500 mt-0.5 text-right"
                  >
                    {product.titleHe}
                  </p>
                )}
              </div>

              {/* Everything this product has cost in AI tokens, across every run
                  and including the research call. Read straight off the product
                  row rather than summed from the images, so the research call -
                  which produces no image - is not silently free. */}
              {product.tokensUsed > 0 && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-violet-50 text-violet-700 border border-violet-200 uppercase tracking-wider inline-flex items-center gap-1.5"
                  title={`${product.tokensUsed.toLocaleString('en-US')} tokens used across all AI calls for this product`}
                >
                  <Coins className="w-2.5 h-2.5" />
                  {formatTokens(product.tokensUsed)} tokens
                </span>
              )}

              {/* Live pipeline status, driven by the SSE job stream. */}
              {job?.status === 'running' || job?.status === 'queued' ? (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 uppercase tracking-wider inline-flex items-center gap-1.5"
                  title={stageLabel || undefined}
                >
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  {job.status === 'queued' ? 'Queued' : stageLabel || 'Working'}
                </span>
              ) : job?.status === 'failed' ? (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 uppercase tracking-wider"
                  title={job.error || undefined}
                >
                  Identification failed
                </span>
              ) : job?.status === 'cancelled' ? (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200 uppercase tracking-wider">
                  Stopped
                </span>
              ) : !product.title.trim() ? (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 uppercase tracking-wider">
                  Pending AI Title
                </span>
              ) : null}

              {/* Upload Images Button Beside Product Title */}
              <button
                onClick={() => onOpenUploadModal?.()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-md transition-colors shadow-xs ml-2"
                title="Upload or add new raw supplier images to product"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Images</span>
              </button>

              {/* Delete Product - dark red, deliberately separated from the
                  other actions so it doesn't get bumped by accident. */}
              <button
                onClick={() => onRequestDeleteProduct?.(product)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded-md transition-colors shadow-xs"
                title="Permanently delete this product and all its images"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Product</span>
              </button>
            </div>

            {/* Takes the user to the delivery tab rather than delivering from
                here. Publishing is worth seeing before it happens: the tab shows
                which images will be sent and which one leads, and the button
                that actually sends them sits beside that. */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setActiveTab('woocommerce')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-md transition-colors shadow-xs"
                title="Review what will be sent, then deliver to WooCommerce"
              >
                <Send className="w-3.5 h-3.5" />
                <span>🚀 Deliver to WooCommerce</span>
              </button>
            </div>

          </div>

          {/* Job failure detail + any error from starting/stopping a job. */}
          {(jobActionError || dealError || (job?.status === 'failed' && job.error)) && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{jobActionError || dealError || job?.error}</span>
            </div>
          )}

          {/* An "Improve Image" edit that failed after its modal was closed.
              Dismissable, because unlike a job there is no row recording it -
              once it is read there is nothing left to come back to. */}
          {improveError && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="flex-1">Improve Image failed: {improveError}</span>
              <button
                onClick={() => setImproveError(null)}
                className="text-red-500 hover:text-red-800 shrink-0"
                title="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Notes from a run that succeeded but skipped something - a single
              image the model refused, or web search returning nothing. Without
              this, a missing image looks like a silent failure. */}
          {job?.status === 'succeeded' && job.error && (
            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl flex items-start gap-2">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{job.error}</span>
            </div>
          )}

          {/* Workflow Progress / Step Indication Bar */}
          {(() => {
            const hasNasBanner = product.images.some(img => img.kind === 'nasbanner');
            // Deliberately NOT keyed off finalSetImages.length: starring an image
            // into the final set is a manual curation action, unrelated to whether
            // the pipeline steps have run or the product has been delivered.
            // 'done' is the store's own last word on a delivery, so it - not the
            // product row, which no step writes - is what says the product is out.
            const isReady =
              delivery?.status === 'done' ||
              product.status === 'final_set_ready' ||
              product.status === 'delivered';

            type StepState = 'finished' | 'warning' | 'active' | 'pending';

            /**
             * Images each step lost the last time it ran, recorded by the step
             * itself. A step that produced something but not everything it set
             * out to is neither done nor untouched, and drawing it as done was
             * the one reading that hid a failure.
             */
            const warnings = product.pipelineWarnings ?? {};
            const warningCount = (step: JobRun): number =>
              step === 'enhance' || step === 'generate' || step === 'banner'
                ? warnings[step] ?? 0
                : 0;

            const warningLabel = (step: JobRun): string => {
              const count = warningCount(step);
              return `${count} image${count === 1 ? '' : 's'} failed in the last run`;
            };

            const totalFailed = WARNABLE_STEPS.reduce(
              (sum, step) => sum + warningCount(step),
              0
            );

            /**
             * What each step has to show for itself.
             *
             * Keyed off what is in the database rather than off the last job,
             * now that the steps run separately: a run of one step says nothing
             * about whether the others have ever happened, and the point of the
             * tracker is to show which of them have.
             *
             * The generated mix deliberately ignores the banner, which has its
             * own step - otherwise making the banner would mark generation done.
             */
            const done: Record<JobRun, boolean> = {
              all: isReady,
              research: Boolean(product.research) || product.title.trim().length > 0,
              enhance: product.images.some(img => img.source === 'gpt_enhanced'),
              generate: product.images.some(
                img =>
                  (img.source === 'gpt_created' && img.kind !== 'nasbanner') ||
                  img.source === 'nanobanana'
              ),
              banner: hasNasBanner,
            };

            // A live run outranks everything - what the step lost last time is
            // being decided again right now. A warning outranks 'finished', and
            // outranks the delivery too: shipping the product does not turn the
            // images that never got made into images that did.
            const stepState = (step: JobRun): StepState =>
              activeSteps.includes(step)
                ? 'active'
                : warningCount(step) > 0
                ? 'warning'
                : done[step] || isReady
                ? 'finished'
                : 'pending';

            const step1State: StepState = 'finished'; // Draft: the product exists
            const researchState = stepState('research');
            const enhanceState = stepState('enhance');
            const generateState = stepState('generate');
            const bannerState = stepState('banner');

            // The last step is WooCommerce delivery, which is driven from the
            // delivery tab rather than from here. It stays pending until the store
            // reports the delivery done, and is never 'active': having finished the
            // step before it is not progress on this one.
            const step4State: StepState = isReady ? 'finished' : 'pending';

            /**
             * The runnable steps, in pipeline order.
             *
             * One node each, all the same markup: they differ only in what they
             * run, what they draw and when they count as done. The Run button
             * above does all four in order; these are for doing one of them.
             */
            const runSteps: Array<{
              run: JobRun;
              label: string;
              icon: React.ReactNode;
              state: StepState;
              title: string;
            }> = [
              {
                run: 'research',
                label: 'research',
                icon: <Eye className="w-3.5 h-3.5" />,
                state: researchState,
                title:
                  'Identify the product, find it online and name it in Hebrew. ' +
                  'The one step that costs a text call rather than an image.',
              },
              {
                run: 'enhance',
                label: 'enhance photos',
                icon: <Wand2 className="w-3.5 h-3.5" />,
                state: enhanceState,
                title:
                  'Redraw and square every supplier photo that has no enhanced version yet',
              },
              {
                run: 'generate',
                label: 'generate images',
                icon: <Sparkles className="w-3.5 h-3.5" />,
                state: generateState,
                title:
                  'Generate the marketing images this product is still missing ' +
                  '(the banner has its own step)',
              },
              {
                run: 'banner',
                label: 'BANNER',
                icon: <Layers className="w-3.5 h-3.5" />,
                state: bannerState,
                title: hasNasBanner
                  ? 'This product already has a NAS banner - delete it to make a new one'
                  : 'Generate the NAS banner',
              },
            ];

            // Global Process Status Summary
            let overallStatusText = 'Stopped / Idle';
            let overallStatusColor = 'bg-slate-100 text-slate-700 border-slate-200';

            if (isJobRunning) {
              // While a run is live the stage is far more informative than the
              // fact that something is happening.
              overallStatusText = stageLabel || 'Process Active';
              overallStatusColor = 'bg-indigo-50 text-indigo-700 border-indigo-200';
            } else if (totalFailed > 0) {
              // Ahead of 'Process Finished': a product can be delivered with
              // images missing from it, and that is worth saying out loud rather
              // than summarising as done.
              overallStatusText = `${totalFailed} Image${totalFailed === 1 ? '' : 's'} Failed`;
              overallStatusColor = 'bg-amber-50 text-amber-700 border-amber-200';
            } else if (step4State === 'finished') {
              overallStatusText = 'Process Finished';
              overallStatusColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
            } else if (job?.status === 'failed') {
              overallStatusText = 'Enrichment Failed';
              overallStatusColor = 'bg-red-50 text-red-700 border-red-200';
            } else if (researchState === 'finished' || generateState === 'finished') {
              overallStatusText = 'Enriched';
              overallStatusColor = 'bg-amber-50 text-amber-700 border-amber-200';
            }

            return (
              <div className="py-2.5 px-4 bg-slate-50 border border-slate-200/80 rounded-xl shadow-2xs">
                
                {/* Stepper Status Header */}
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    Pipeline Progress Tracker
                  </span>
                  <div className="flex items-center gap-2">

                    {/* The 1+1 deal, beside the button whose run it changes.
                        Off unless this product has been marked as one: it changes
                        the name the store lists and what the banner sells, so it
                        is never something a product acquires by accident. */}
                    <button
                      onClick={handleToggleDeal}
                      disabled={isRunBlocked || isSavingDeal}
                      aria-pressed={isDeal}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold flex items-center gap-1.5 border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        isDeal
                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                          : 'bg-white text-slate-500 border-slate-200 hover:text-slate-700 hover:border-slate-300'
                      }`}
                      title={
                        isRunBlocked
                          ? `${activeLabel} is running - stop it before changing the 1+1 deal`
                          : isDeal
                          ? 'Sold as a 1+1 deal: the Hebrew name ends in 1+1 (דיל זוגי, מקבלים 2 יחידות), and the NAS banner shows two units, 1+1 in its headline and the offer in a corner box. Click to turn it off.'
                          : 'Sell this product as a 1+1 deal: adds 1+1 (דיל זוגי, מקבלים 2 יחידות) to the end of the Hebrew name, and has the NAS banner show two units, 1+1 in its headline and the offer in a corner box.'
                      }
                    >
                      <span
                        className={`relative w-5 h-2.5 rounded-full transition-colors ${
                          isDeal ? 'bg-indigo-600' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 w-1.5 h-1.5 rounded-full bg-white transition-all ${
                            isDeal ? 'left-3' : 'left-0.5'
                          }`}
                        />
                      </span>
                      <span>1+1</span>
                    </button>

                    <div className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold flex items-center gap-1.5 border ${overallStatusColor}`}>
                      {isJobRunning ? (
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-600"></span>
                        </span>
                      ) : step4State === 'finished' && totalFailed === 0 ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                      )}
                      <span>{overallStatusText}</span>
                    </div>

                    {isJobRunning ? (
                      <button
                        onClick={handleStop}
                        className="px-2.5 py-0.5 bg-red-600 hover:bg-red-700 text-white rounded-md text-[10px] font-bold flex items-center gap-1 shadow-2xs transition-colors"
                        title="Stop the running job"
                      >
                        <X className="w-2.5 h-2.5" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        onClick={() => handleRun()}
                        disabled={pipelineInputCount === 0 || isStartingRun}
                        className="px-2.5 py-0.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-md text-[10px] font-bold flex items-center gap-1 shadow-2xs transition-colors"
                        title={
                          pipelineInputCount === 0
                            ? 'Upload a supplier photo first - videos are not processed by the pipeline'
                            : 'Identify the product, find it online, optimize every image ' +
                              'and generate new marketing images in Hebrew'
                        }
                      >
                        <Play className="w-2.5 h-2.5 fill-white" />
                        <span>Run</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Stepper Visual Nodes & Lines (Compact Indigo & Emerald circle style) */}
                <div className="relative flex items-center justify-between max-w-3xl mx-auto py-1">

                  {/* Step 1: Draft */}
                  <div className="flex flex-col items-center relative z-10 text-center w-20 group">
                    <div className="relative">
                      <div className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-xs ring-1 ring-indigo-200">
                        <FileText className="w-3.5 h-3.5" />
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1">draft</span>
                  </div>

                  {/* One node per runnable step, each preceded by the line that
                      reaches it. Clicking a node runs that step alone. */}
                  {runSteps.map(step => (
                    <React.Fragment key={step.run}>
                      <div className="flex-1 h-1 mx-1 -mt-3.5 relative">
                        <div className={`h-full rounded-full transition-all ${
                          step.state === 'warning'
                            ? 'bg-amber-500'
                            : step.state !== 'pending'
                            ? 'bg-indigo-600'
                            : 'border-t-2 border-dashed border-slate-300 bg-transparent'
                        }`} />
                      </div>

                      <div className="flex flex-col items-center relative z-10 text-center w-24 group">
                        <div className="relative">
                          {step.state === 'active' && (
                            <span className="absolute -inset-1 rounded-full bg-indigo-500/50 animate-ping opacity-75" />
                          )}
                          <button
                            onClick={() => handleRun(step.run)}
                            disabled={isRunBlocked || pipelineInputCount === 0}
                            className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                              step.state === 'active'
                                ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-500 ring-offset-1 animate-pulse'
                                : step.state === 'warning'
                                ? 'bg-amber-500 text-white shadow-xs ring-1 ring-amber-200 hover:bg-amber-600'
                                : step.state === 'finished'
                                ? 'bg-indigo-600 text-white shadow-xs ring-1 ring-indigo-200'
                                : 'bg-white text-slate-400 border border-slate-300 hover:border-indigo-400 hover:text-indigo-600'
                            }`}
                            title={
                              pipelineInputCount === 0
                                ? 'Upload a supplier photo first - videos are not processed by the pipeline'
                                : isRunBlocked
                                ? `${activeLabel} is running - stop it before starting another step`
                                : step.state === 'warning'
                                ? `${warningLabel(step.run)} - run this step again to retry`
                                : step.title
                            }
                          >
                            {step.icon}
                          </button>
                        </div>
                        <span className="text-[11px] font-bold text-slate-800 mt-1 leading-tight text-center max-w-[96px]">
                          {step.run === counterStep && stageLabel ? stageLabel : step.label}
                        </span>
                      </div>
                    </React.Fragment>
                  ))}

                  {/* Connecting Line -> ready */}
                  <div className="flex-1 h-1 mx-1 -mt-3.5 relative">
                    <div className={`h-full rounded-full transition-all ${
                      step4State === 'finished' ? 'bg-emerald-600' : 'border-t-2 border-dashed border-slate-300 bg-transparent'
                    }`} />
                  </div>

                  {/* Last step: WooCommerce delivery. Nothing to run from here -
                      once the store reports the delivery done, the node becomes a
                      way back to the tab that shows what was sent. */}
                  <div className="flex flex-col items-center relative z-10 text-center w-20 group">
                    <div className="relative">
                      <button
                        onClick={() => setActiveTab('woocommerce')}
                        disabled={step4State !== 'finished'}
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                          step4State === 'finished'
                            ? 'bg-emerald-600 text-white shadow-xs ring-1 ring-emerald-200 cursor-pointer hover:bg-emerald-700'
                            : 'bg-white text-slate-300 border border-slate-300 cursor-not-allowed'
                        }`}
                        title={
                          step4State === 'finished'
                            ? 'Delivered - open the WooCommerce delivery tab'
                            : 'Not delivered to WooCommerce yet'
                        }
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1">ready</span>
                  </div>

                </div>
              </div>
            );
          })()}

          {/* Tab Navigation */}
          <div className="flex border-b border-slate-200 gap-6 text-xs font-medium pt-2">
            <button
              onClick={() => setActiveTab('images')}
              className={`pb-2.5 border-b-2 flex items-center gap-2 transition-colors ${
                activeTab === 'images'
                  ? 'border-indigo-600 text-indigo-700 font-bold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <ImageIcon className="w-4 h-4" />
              <span>Image Studio & Curation ({product.images.length})</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold">
                {finalSetImages.length} Final Set
              </span>
            </button>

            <button
              disabled
              className="pb-2.5 border-b-2 border-transparent flex items-center gap-2 opacity-40 cursor-not-allowed text-slate-400"
              title="Disabled for now"
            >
              <Sliders className="w-4 h-4" />
              <span>Product Specs & Colors</span>
              <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Disabled</span>
            </button>

            <button
              onClick={() => setActiveTab('woocommerce')}
              className={`pb-2.5 border-b-2 flex items-center gap-2 transition-colors ${
                activeTab === 'woocommerce'
                  ? 'border-indigo-600 text-indigo-700 font-bold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Code className="w-4 h-4" />
              <span>WooCommerce Delivery Payload</span>
            </button>
          </div>

        </div>
      </div>

      {/* Main Tab Content */}
      <div className="flex-1 p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6">
        
        {/* TAB 1: IMAGE STUDIO */}
        {activeTab === 'images' && (
          <div className="space-y-6">
            
            {/* Image Curation Filter Bar & Download Toolbar */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              
              {/* Category Filter Pills */}
              <div className="flex items-center gap-1 overflow-x-auto text-xs">
                <span className="text-slate-400 font-medium mr-1 flex items-center gap-1">
                  <Filter className="w-3.5 h-3.5" /> View:
                </span>
                
                <button
                  onClick={() => setImageFilter('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'all'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  All Images ({countMatching('all')})
                </button>

                <button
                  onClick={() => setImageFilter('final')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'final'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                  }`}
                >
                  ⭐ Final Set ({finalSetImages.length})
                </button>

                <button
                  onClick={() => setImageFilter('raw')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'raw'
                      ? 'bg-amber-600 text-white'
                      : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  }`}
                >
                  Supplier Raw ({countMatching('raw')})
                </button>

                <button
                  onClick={() => setImageFilter('ai')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'ai'
                      ? 'bg-purple-600 text-white'
                      : 'bg-purple-50 text-purple-700 hover:bg-purple-100'
                  }`}
                >
                  GPT created ({countMatching('ai')})
                </button>

                <button
                  onClick={() => setImageFilter('banner')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'banner'
                      ? 'bg-blue-600 text-white'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                  }`}
                >
                  BANNER ({countMatching('banner')})
                </button>
              </div>

              {/* Download Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => downloadZipPack(true)}
                  disabled={isZipping || finalSetImages.length === 0}
                  className="px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors flex items-center gap-1.5 disabled:opacity-50"
                  title="Download ZIP package containing only the final set images"
                >
                  {isZipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>Download Final Set ({finalSetImages.length})</span>
                </button>

                <button
                  onClick={() => downloadZipPack(false)}
                  disabled={isZipping}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md transition-colors flex items-center gap-1.5"
                  title="Download ZIP package containing all product images (excluding supplier raw images)"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>
                    Download All (
                    {product.images.filter((i) => i.source !== 'raw_supplier' && !i.isVideo).length})
                  </span>
                </button>
              </div>

            </div>

            {/* Edits still running. The per-card overlay covers the usual case,
                but an image being improved can sit under a different filter than
                the one on screen - so this says so wherever the user is. */}
            {improvingIds.length > 0 && (
              <div className="p-3 bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs rounded-xl flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                <span>
                  Improving {improvingIds.length}{' '}
                  {improvingIds.length === 1 ? 'image' : 'images'}. This carries on if you
                  close the window - each one updates by itself when it is done.
                </span>
              </div>
            )}

            {/* Image Grid Display */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredImages.map((img, idx) => {
                const isInFinal = img.inFinalSet;
                // Videos are supplier uploads too, so they follow the raw rules:
                // no final-set star, and no AI edit.
                const isRaw = isSupplierRaw(img);
                const fileName = getImageFileName(img);
                const isImproving = improvingIds.includes(img.id);

                return (
                  <div
                    key={img.id}
                    className={`bg-white rounded-xl border transition-all duration-200 overflow-hidden flex flex-col group relative ${
                      isInFinal
                        ? 'border-2 border-indigo-500 ring-4 ring-indigo-50 shadow-md'
                        : 'border border-slate-200 hover:border-slate-300 shadow-2xs'
                    }`}
                  >
                    {/* An edit is in flight on this image. Covers the whole card
                        rather than sitting in a corner: the picture underneath is
                        about to be replaced, so inviting further clicks on it
                        would be inviting a second edit of something already gone. */}
                    {isImproving && (
                      <div className="absolute inset-0 z-20 bg-white/80 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-center px-4">
                        <Loader2 className="w-6 h-6 text-indigo-600 animate-spin" />
                        <span className="text-xs font-semibold text-slate-800">
                          Improving this image
                        </span>
                        <span className="text-[11px] text-slate-500">
                          Usually under a minute. It updates by itself.
                        </span>
                      </div>
                    )}

                    {/* Top Image Preview Area.
                        Square and object-contain: pipeline output is already
                        1600x1600, and cropping a product photo to fill a 4:3 box
                        is how you end up unable to see the item you are judging. */}
                    <div className="relative aspect-square bg-white overflow-hidden">
                      {/* A video shows the key frame ffmpeg pulled out of it at
                          upload time - a still, so the grid stays a grid and
                          twenty cards do not each hold a decoding video. The
                          clip itself plays in the lightbox, on click. */}
                      {img.isVideo ? (
                        <button
                          type="button"
                          onClick={() => setLightboxTarget(img)}
                          className="w-full h-full relative bg-slate-900 group/play cursor-pointer"
                          title="Click to play the video"
                        >
                          {img.posterUrl ? (
                            <img
                              src={img.posterUrl}
                              alt={fileName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            // ffmpeg was not available to extract a frame. The
                            // video still plays; there is just nothing to show.
                            <span className="w-full h-full flex items-center justify-center text-slate-500">
                              <Film className="w-10 h-10" />
                            </span>
                          )}
                          <span className="absolute inset-0 flex items-center justify-center bg-slate-900/20 group-hover/play:bg-slate-900/35 transition-colors">
                            <span className="w-14 h-14 rounded-full bg-white/90 group-hover/play:bg-white flex items-center justify-center shadow-lg transition-transform group-hover/play:scale-105">
                              <Play className="w-6 h-6 text-slate-900 fill-slate-900 ml-0.5" />
                            </span>
                          </span>
                        </button>
                      ) : (
                        <img
                          src={img.url}
                          alt={fileName}
                          referrerPolicy="no-referrer"
                          onClick={() => setLightboxTarget(img)}
                          className="w-full h-full object-contain cursor-zoom-in"
                          title="Click to view full image"
                        />
                      )}

                      {/* Source Origin Badge */}
                      <div className="absolute top-3 left-3 z-10 flex items-center gap-1.5">
                        {getSourceBadge(img.source)}
                        {img.kind && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-white/90 text-slate-700 border border-slate-200 backdrop-blur-xs shadow-xs">
                            {KIND_LABELS[img.kind] ?? img.kind}
                          </span>
                        )}
                      </div>

                      {/* Final Set Selection Toggle (Excluded for raw supplier images) */}
                      {!isRaw && (
                        <button
                          onClick={() => handleToggleFinalSet(img.id)}
                          className={`absolute top-3 right-3 z-10 px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all shadow-md ${
                            isInFinal
                              ? 'bg-indigo-600 text-white border border-indigo-400'
                              : 'bg-white/90 text-slate-700 hover:bg-white border border-slate-200 backdrop-blur-xs'
                          }`}
                          title={isInFinal ? "Remove from Final Set" : "Add to Final Set"}
                        >
                          <Star className={`w-3.5 h-3.5 ${isInFinal ? 'fill-white' : 'text-slate-400'}`} />
                          <span>{isInFinal ? 'In Final Set' : 'Select'}</span>
                        </button>
                      )}
                    </div>

                    {/* Image Card Body */}
                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between bg-white">
                      
                      {/* Image File Name Display */}
                      <div className="bg-slate-50 border border-slate-200/80 p-2.5 rounded-lg space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase text-slate-400 tracking-wider block">
                            {img.isVideo ? 'Video File Name' : 'Image File Name'}
                          </span>
                          {img.width && img.height && (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {img.width}×{img.height}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono font-medium text-slate-800 break-all leading-tight">
                          {fileName}
                        </p>

                        {/* What the AI call that produced this image cost, in
                            time and tokens. Absent on plain uploads, and on rows
                            written before these were recorded. */}
                        {(img.durationMs !== null || img.tokensUsed !== null) && (
                          <div className="flex items-center gap-2.5 pt-1 text-[10px] font-mono text-slate-500">
                            {img.durationMs !== null && (
                              <span
                                className="inline-flex items-center gap-1"
                                title="Wall-clock time of the AI call, including any rate-limit retries"
                              >
                                <Clock className="w-2.5 h-2.5 text-slate-400" />
                                {formatDuration(img.durationMs)}
                              </span>
                            )}
                            {img.tokensUsed !== null && (
                              <span
                                className="inline-flex items-center gap-1"
                                title={`${img.tokensUsed.toLocaleString('en-US')} tokens`}
                              >
                                <Coins className="w-2.5 h-2.5 text-slate-400" />
                                {formatTokens(img.tokensUsed)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Provenance for harvested images. Always shown, never
                          hidden - where a web image came from is exactly the
                          thing you need to be able to check later. */}
                      {img.originUrl && (
                        <a
                          href={img.originUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="text-[11px] text-amber-700 hover:text-amber-800 hover:underline flex items-center gap-1 break-all"
                          title={img.originUrl}
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span className="truncate">{img.originUrl}</span>
                        </a>
                      )}


                      {/* Set by the pipeline for the images it produces. Raw
                          uploads and optimized copies stay unset, so those still
                          read as deferred rather than pretending to be classified. */}
                      {(() => {
                        const tag = img.tags?.[0];
                        return (
                          <div
                            className={`flex items-center justify-end text-xs pt-0.5 ${tag ? '' : 'opacity-50'}`}
                            title={tag ? undefined : DEFERRED_TITLE}
                          >
                            <span
                              className={`px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider border ${
                                tag
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                  : 'bg-slate-100 text-slate-500 border-slate-200'
                              }`}
                            >
                              {tag || 'Not set'}
                            </span>
                          </div>
                        );
                      })()}

                      {/* User's custom prompt - displayed ONLY for images edited via the
                          "Improve Image" button, never for the automatic pipeline's own
                          prompts (those live in promptUsed, a separate field). */}
                      {img.userPrompt && (
                        <div className="text-[11px] bg-indigo-50/60 border border-indigo-100 p-2 rounded-xl text-indigo-900 line-clamp-3">
                          <span className="font-semibold text-indigo-700">Improve prompt: </span>
                          {img.userPrompt}
                        </div>
                      )}

                      {/* Action Toolbar */}
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">

                        {/* Nothing to improve on a video: the image model edits
                            images, and the route refuses one anyway. */}
                        {img.isVideo ? (
                          <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                            <Film className="w-3.5 h-3.5" />
                            Not processed by AI
                          </span>
                        ) : (
                          <button
                            onClick={() => onOpenImproveModal(img)}
                            className="text-xs font-semibold text-indigo-700 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100/80 px-2.5 py-1.5 rounded-md border border-indigo-200/60 transition-colors flex items-center gap-1.5"
                            title="Improve this image with custom AI prompt"
                          >
                            <Wand2 className="w-3.5 h-3.5" />
                            <span>Improve Image</span>
                          </button>
                        )}

                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => downloadSingleImage(img.url, fileName)}
                            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Download single image"
                          >
                            <Download className="w-4 h-4" />
                          </button>

                          <button
                            onClick={() => handleDeleteImage(img.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title="Delete image"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                      </div>

                    </div>
                  </div>
                );
              })}
            </div>

            {/* The default tab now hides supplier uploads, so a product that has
                only raw assets lands on an empty grid - say where they went. */}
            {filteredImages.length === 0 && (
              <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-8 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-700">
                  Nothing to show in this view
                </p>
                {countMatching('raw') > 0 && (
                  <p className="text-xs text-slate-500">
                    This product has {countMatching('raw')} supplier upload
                    {countMatching('raw') === 1 ? '' : 's'}.{' '}
                    <button
                      onClick={() => setImageFilter('raw')}
                      className="font-semibold text-amber-700 hover:underline"
                    >
                      Show Supplier Raw
                    </button>
                  </p>
                )}
              </div>
            )}

          </div>
        )}

        {/* TAB 2: SPECS & METADATA */}
        {activeTab === 'specs' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-6">
            
            <div className="border-b border-slate-200 pb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Product Attributes & E-Commerce Specifications
                </h3>
                <p className="text-xs text-slate-500">
                  Manage colors, dimensions, prices, and descriptions before WooCommerce delivery
                </p>
              </div>
            </div>

            {/* Title, Price, Category & SKU */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  E-Commerce Product Title
                </label>
                <input
                  type="text"
                  value={product.title}
                  onChange={(e) => handleMetadataChange('title', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Product SKU
                </label>
                <input
                  type="text"
                  value={product.sku}
                  onChange={(e) => handleMetadataChange('sku', e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Regular Price ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={product.price}
                  onChange={(e) => handleMetadataChange('price', parseFloat(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Product Category
                </label>
                <input
                  type="text"
                  value={product.category}
                  onChange={(e) => handleMetadataChange('category', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

            </div>

            {/* Colors Swatches Manager */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                <Palette className="w-4 h-4 text-teal-600" />
                Color Variations & Swatches ({(product.colors ?? []).length})
              </label>

              {/* Swatch List */}
              <div className="flex flex-wrap gap-2">
                {(product.colors ?? []).map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-xl shadow-2xs text-xs"
                  >
                    <span
                      className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                      style={{ backgroundColor: c.hex }}
                    />
                    <span className="font-medium text-slate-800">{c.name}</span>
                    <button
                      onClick={() => handleRemoveColor(c.id)}
                      className="text-slate-400 hover:text-red-500 ml-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Add New Color */}
              <div className="flex gap-2 items-center pt-2">
                <input
                  type="text"
                  placeholder="Color Name (e.g. Sage Green)"
                  value={newColorName}
                  onChange={(e) => setNewColorName(e.target.value)}
                  className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                />
                <input
                  type="color"
                  value={newColorHex}
                  onChange={(e) => setNewColorHex(e.target.value)}
                  className="w-8 h-8 rounded-lg cursor-pointer border border-slate-200"
                />
                <button
                  onClick={handleAddColor}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-xl hover:bg-slate-800"
                >
                  Add Color
                </button>
              </div>
            </div>

            {/* Sizes Manager */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                <Ruler className="w-4 h-4 text-teal-600" />
                Available Sizes ({(product.sizes ?? []).length})
              </label>

              <div className="flex flex-wrap gap-2">
                {(product.sizes ?? []).map((sz) => (
                  <span
                    key={sz}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-800"
                  >
                    {sz}
                    <button
                      onClick={() => handleRemoveSize(sz)}
                      className="text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  placeholder="Size (e.g. Standard, XL, 175cm)"
                  value={newSizeInput}
                  onChange={(e) => setNewSizeInput(e.target.value)}
                  className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                />
                <button
                  onClick={handleAddSize}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-xl hover:bg-slate-800"
                >
                  Add Size
                </button>
              </div>
            </div>

            {/* Dimensions & Weight */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                Product Dimensions & Weight
              </label>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Length (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions?.lengthCm ?? 0}
                    onChange={(e) => handleDimensionChange('lengthCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Width (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions?.widthCm ?? 0}
                    onChange={(e) => handleDimensionChange('widthCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Height (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions?.heightCm ?? 0}
                    onChange={(e) => handleDimensionChange('heightCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={product.dimensions?.weightKg ?? 0}
                    onChange={(e) => handleDimensionChange('weightKg', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>
              </div>
            </div>

            {/* Descriptions */}
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Short Description
                </label>
                <textarea
                  rows={2}
                  value={product.shortDescription}
                  onChange={(e) => handleMetadataChange('shortDescription', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Detailed Description
                </label>
                <textarea
                  rows={4}
                  value={product.description}
                  onChange={(e) => handleMetadataChange('description', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>
            </div>

          </div>
        )}

        {/* TAB 3: WOOCOMMERCE DELIVERY & PAYLOAD */}
        {activeTab === 'woocommerce' && (
          <div className="space-y-6">
            
            {/* Delivery Banner & One-Click Trigger */}
            <div className="bg-slate-900 text-white p-6 rounded-xl border border-slate-800 shadow-md space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider">
                    WooCommerce Integration
                  </span>
                  <h3 className="text-lg font-bold text-white">
                    Ready to Publish Product & Final Curated Set
                  </h3>
                </div>

                {/* Split button: the left half delivers to the store named on
                    it, the caret picks a different one. The name is on the
                    button itself because with several stores configured, "where
                    did that just go?" must not be a question. */}
                <div className="relative shrink-0">
                  <div className="flex items-stretch">
                    <button
                      onClick={handleDeliverToWoo}
                      disabled={
                        isDelivering ||
                        isRunBlocked ||
                        finalSetImages.length === 0 ||
                        !targetSite
                      }
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-l-lg transition-all shadow-md disabled:opacity-50"
                      title={
                        !targetSite
                          ? 'No store is ready - add or enable one in System Settings > WooCommerce'
                          : finalSetImages.length === 0
                            ? 'Star at least one image into the final set first'
                            : isRunBlocked && !isDelivering
                              ? 'Wait for the current run to finish'
                              : `Send this product and its final set to ${targetSite.name}`
                      }
                    >
                      {isDelivering ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Delivering...
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          {delivery?.status === 'done' &&
                          delivery.siteId === (targetSite?.id ?? null)
                            ? 'Deliver Again'
                            : 'One-Click Deliver Product'}
                          {targetSite && (
                            <span className="text-indigo-200 font-semibold">
                              → {targetSite.name}
                            </span>
                          )}
                        </>
                      )}
                    </button>

                    <button
                      onClick={() => setIsSitePickerOpen((open) => !open)}
                      disabled={isDelivering}
                      aria-label="Choose a store"
                      title="Choose which store to deliver to"
                      className="px-2.5 py-2.5 text-white bg-indigo-600 hover:bg-indigo-500 rounded-r-lg border-l border-indigo-500/60 transition-all shadow-md disabled:opacity-50"
                    >
                      <ChevronDown
                        className={`w-4 h-4 transition-transform ${
                          isSitePickerOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  </div>

                  {isSitePickerOpen && (
                    <>
                      {/* Catches the next click anywhere else, so the menu closes
                          the way every other menu does. */}
                      <div
                        className="fixed inset-0 z-10"
                        onClick={() => setIsSitePickerOpen(false)}
                      />
                      <div className="absolute right-0 top-full mt-1 z-20 w-72 max-h-72 overflow-y-auto bg-white rounded-xl border border-slate-200 shadow-xl py-1">
                        {deliverableSites.length === 0 ? (
                          <p className="px-3 py-3 text-[11px] text-slate-500">
                            No store is ready to receive a delivery. Add one - or fill in
                            its application password - under System Settings &rarr;
                            WooCommerce.
                          </p>
                        ) : (
                          deliverableSites.map((site) => (
                            <button
                              key={site.id}
                              onClick={() => {
                                setPickedSiteId(site.id);
                                setIsSitePickerOpen(false);
                              }}
                              className={`w-full text-left px-3 py-2 flex items-start gap-2 hover:bg-slate-50 transition-colors ${
                                targetSite?.id === site.id ? 'bg-indigo-50/60' : ''
                              }`}
                            >
                              <Check
                                className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                                  targetSite?.id === site.id
                                    ? 'text-indigo-600'
                                    : 'text-transparent'
                                }`}
                              />
                              <span className="min-w-0">
                                <span className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs font-semibold text-slate-900">
                                    {site.name}
                                  </span>
                                  {site.isDefault && (
                                    <span className="text-[10px] text-slate-400">default</span>
                                  )}
                                  {delivery?.status === 'done' &&
                                    delivery.siteId === site.id && (
                                      <span className="text-[10px] text-emerald-600 font-medium">
                                        delivered
                                      </span>
                                    )}
                                </span>
                                <span className="block text-[11px] text-slate-400 font-mono truncate">
                                  {site.siteUrl}
                                </span>
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Why the click did not take. Distinct from a delivery that ran
                  and failed, which is reported below with the store's own words. */}
              {deliveryError && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-200 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{deliveryError}</span>
                </div>
              )}

              {delivery && (
                <div className="space-y-2">
                  {/* In flight - the store's own status, which moves through
                      importing, generating and applying over a minute or two. */}
                  {!isDeliveryFinished(delivery.status) && (
                    <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-100 text-xs flex items-center gap-2">
                      <Loader2 className="w-4 h-4 text-indigo-300 animate-spin shrink-0" />
                      <span>
                        {DELIVERY_STATUS_LABELS[delivery.status as DeliveryStatus] ?? delivery.status}
                        {delivery.siteName && (
                          <span className="text-indigo-300/70"> · {delivery.siteName}</span>
                        )}
                        {delivery.remoteJobId != null && (
                          <span className="text-indigo-300/70"> · store job #{delivery.remoteJobId}</span>
                        )}
                      </span>
                    </div>
                  )}

                  {delivery.status === 'done' && (
                    <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        {/* Draft, deliberately: the store creates it unpublished
                            so a human reviews it before it goes live. Saying so
                            here stops people hunting the shop front for it. */}
                        <span>
                          Delivered to <strong>{delivery.siteName ?? 'a store that has since been removed'}</strong>{' '}
                          as a <strong>draft</strong>
                          {delivery.remoteProductId != null && <> · product #{delivery.remoteProductId}</>}
                          {delivery.mediaImported > 0 && <> · {delivery.mediaImported} images imported</>}
                        </span>
                      </div>
                      {delivery.editUrl && (
                        <a
                          href={delivery.editUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-emerald-300 hover:underline flex items-center gap-1 font-medium shrink-0"
                        >
                          Review &amp; publish <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}

                  {delivery.status === 'failed' && (
                    <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-200 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span>
                        {delivery.siteName && (
                          <span className="text-red-300/80">{delivery.siteName}: </span>
                        )}
                        {delivery.errorMessage || 'The delivery failed.'}
                        {delivery.errorCode && (
                          <span className="text-red-300/70 font-mono"> ({delivery.errorCode})</span>
                        )}
                      </span>
                    </div>
                  )}

                  {/* Worth showing on a success too: the store finishes the job
                      even when individual images could not be downloaded. */}
                  {delivery.mediaFailed.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-100 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1 min-w-0">
                        <span>
                          The store could not download {delivery.mediaFailed.length} image(s).
                          Check that its server can reach this app's address.
                        </span>
                        <ul className="font-mono text-[10px] text-amber-300/80 space-y-0.5 break-all">
                          {delivery.mediaFailed.map((url) => (
                            <li key={url}>{url}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Final Image Set Grid - also where the featured image is chosen */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Selected Final Image Set ({finalSetImages.length} images)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    {finalSetImages.length === 0
                      ? 'Star images in the studio to build the set.'
                      : featuredImage?.isFeatured
                        ? 'Click any image to change the featured image.'
                        : 'Click any image to choose the featured image. Suggested pick is highlighted.'}
                  </p>
                </div>
                <button
                  onClick={() => setActiveTab('images')}
                  className="text-xs text-teal-700 hover:underline font-medium shrink-0"
                >
                  Manage Images in Studio
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
                {finalSetImages.map((img, idx) => {
                  const isFeatured = featuredImage?.id === img.id;
                  return (
                    <button
                      key={img.id}
                      onClick={() => handleSetFeatured(img.id)}
                      // Ring rather than border so the highlight does not shift
                      // the tiles around it when the pick moves.
                      className={`relative aspect-square rounded-xl bg-slate-100 overflow-hidden border transition-all ${
                        isFeatured
                          ? 'border-amber-400 ring-2 ring-amber-400'
                          : 'border-slate-200 hover:border-amber-300 hover:ring-2 hover:ring-amber-200'
                      }`}
                      title={
                        isFeatured
                          ? 'This is the featured image'
                          : 'Make this the featured image'
                      }
                    >
                      <img
                        src={img.url}
                        alt={product.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-1 left-1 bg-slate-900/80 text-white text-[9px] font-bold px-1.5 py-0.5 rounded">
                        #{idx + 1}
                      </span>
                      {isFeatured && (
                        <span className="absolute top-1 right-1 inline-flex items-center gap-0.5 bg-amber-400 text-slate-900 text-[9px] font-bold px-1.5 py-0.5 rounded">
                          <Star className="w-2.5 h-2.5 fill-current" />
                          {/* The suggestion is labelled as one until the user
                              accepts it, so nobody reads a derived default as a
                              decision that was already made. */}
                          {img.isFeatured ? 'Featured' : 'Suggested'}
                        </span>
                      )}
                      <span className="absolute bottom-1 right-1 bg-teal-600 text-white text-[9px] font-semibold px-1 py-0.2 rounded capitalize">
                        {img.source.replace('_', ' ')}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* The two custom fields that ride alongside the gallery. Shown
                because they are easy to forget: neither has to be in the final
                set, so nothing else on this page reveals that they are going.
                They are also the first thing to become wrong when the chosen
                store does not take custom fields, hence the heading below. */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                {targetSite && !targetSite.sendAcf ? 'Not sent to this store' : 'Also sent'}
              </h4>

              {targetSite && !targetSite.sendAcf && (
                <p className="text-[11px] text-slate-500">
                  Custom fields are turned off for {targetSite.name}, so the banner and the
                  video below stay behind - it receives the name and the gallery only.
                  Change that under System Settings &rarr; WooCommerce.
                </p>
              )}

              <div
                className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${
                  targetSite && !targetSite.sendAcf ? 'opacity-50' : ''
                }`}
              >
                <div className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50">
                  {bannerImage ? (
                    <img
                      src={bannerImage.thumbUrl || bannerImage.url}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-lg bg-slate-200 flex items-center justify-center shrink-0">
                      <ImageIcon className="w-4 h-4 text-slate-400" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800">Banner image</div>
                    <div className="text-[11px] text-slate-500">
                      {bannerImage
                        ? 'The NAS banner, sent as a custom field.'
                        : 'No NAS banner yet - the field is omitted.'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50">
                  {primaryVideo?.posterUrl ? (
                    <img
                      src={primaryVideo.posterUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-lg bg-slate-200 flex items-center justify-center shrink-0">
                      <Film className="w-4 h-4 text-slate-400" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800">Video</div>
                    <div className="text-[11px] text-slate-500">
                      {primaryVideo
                        ? 'Embedded under the images. The first upload wins when there are several.'
                        : 'No video uploaded - the field is omitted.'}
                    </div>
                  </div>
                </div>
              </div>

              {finalSetImages.length > MAX_DELIVERED_IMAGES && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    The store accepts {MAX_DELIVERED_IMAGES} images per product. The last{' '}
                    {finalSetImages.length - MAX_DELIVERED_IMAGES} of your {finalSetImages.length}{' '}
                    will not be sent.
                  </span>
                </div>
              )}
            </div>

          </div>
        )}

      </div>

      {/* Scroll-to-top - only worth showing once there's real distance to cover. */}
      {showScrollTop && (
        <button
          onClick={scrollToTop}
          className="fixed bottom-6 right-6 z-20 w-10 h-10 rounded-full bg-slate-900/90 hover:bg-slate-800 text-white shadow-lg flex items-center justify-center transition-colors backdrop-blur-xs"
          title="Scroll to top"
          aria-label="Scroll to top"
        >
          <ArrowUp className="w-4 h-4" />
        </button>
      )}

      {/* Removed: a URL-based "add image" modal that no visible control could open
          and that posted to a route which no longer accepts images by URL.
          Real uploads go through MultiFileUploadModal via onOpenUploadModal. */}

      <ImageImproveModal
        image={improveTarget}
        productTitle={product.title}
        isOpen={improveTarget !== null}
        onClose={() => setImproveTarget(null)}
        onImprove={handleImproveImage}
      />

      <ImageLightbox
        image={lightboxTarget}
        fileName={lightboxTarget ? getImageFileName(lightboxTarget) : ''}
        onClose={() => setLightboxTarget(null)}
        onDownload={downloadSingleImage}
      />
    </main>
  );
};
