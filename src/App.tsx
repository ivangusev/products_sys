import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ProductSidebar } from './components/ProductSidebar';
import { ProductWorkspace } from './components/ProductWorkspace';
import { MultiFileUploadModal } from './components/MultiFileUploadModal';
import { DeleteProductConfirmModal } from './components/DeleteProductConfirmModal';
import { SettingsModal, AppSettings, SettingsUpdate } from './components/SettingsModal';
import { Product, ProductSummary, Job, JobEvent, JobRun, WpSite } from './types';
// How an incoming update is folded into what is already on screen - the rules
// that decide whether a REST response or a job event is the newer truth. See
// productState.ts; they are separated out because they are unit-testable and
// have real edge cases, not because App.tsx is long.
import {
  summarizeProduct,
  mergeProduct,
  mergeSummary,
  insertSummary,
  upsertSummary,
} from './lib/productState';

// The only route this app has: "/" (nothing selected) and "/products/:id"
// (that product open). Small enough that pulling in a router is not worth it -
// plain History API pushState/popstate gets copy-a-link and back/forward for free.
const parseProductIdFromPath = (pathname: string): number | null => {
  const match = pathname.match(/^\/products\/(\d+)\/?$/);
  return match ? Number(match[1]) : null;
};

export default function App() {
  // The catalog list - lightweight, one cover image each. See ProductSummary.
  const [products, setProducts] = useState<ProductSummary[]>([]);
  // True once GET /api/products has actually come back with a list - needed to
  // tell "URL has an id we haven't checked yet" apart from "URL has an id that
  // doesn't exist", which should redirect back to "/". Deliberately not set on
  // a failed request: an empty list we never received is not evidence that the
  // product in the URL is gone, and treating it as such loses the deep link.
  const [productsLoaded, setProductsLoaded] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<number | null>(() =>
    parseProductIdFromPath(window.location.pathname)
  );

  // The full detail (all images included) of whichever product is open, fetched
  // on demand as selectedProductId changes - not carried in `products` above.
  const [openProduct, setOpenProduct] = useState<Product | null>(null);
  const [isLoadingProduct, setIsLoadingProduct] = useState(false);
  // Why the open product could not be loaded, if it couldn't. Shown in the
  // workspace instead of leaving the previous product on screen under the new
  // URL - acting on that (a final-set toggle, an improve) would write to the
  // wrong product.
  const [productLoadError, setProductLoadError] = useState<string | null>(null);
  // Bumped by the workspace's Retry button to re-run the load effect for the
  // same id, which it would otherwise skip as unchanged.
  const [productReloadKey, setProductReloadKey] = useState(0);

  // Lets the SSE handlers, which subscribe once, see the current selection
  // without re-subscribing every time it changes.
  const selectedIdRef = useRef(selectedProductId);
  selectedIdRef.current = selectedProductId;

  // The single place that changes which product is open AND keeps the URL in
  // sync, so a copied link or a browser refresh always lands on the same product.
  // `replace: true` is for navigation that is a side-effect of something else
  // (a product got deleted, a stale link pointed at a product that's gone) -
  // those shouldn't leave a back-button breadcrumb of their own.
  const navigateToProduct = useCallback(
    (id: number | null, opts?: { replace?: boolean }) => {
      setSelectedProductId(id);
      const path = id !== null ? `/products/${id}` : '/';
      if (window.location.pathname !== path) {
        if (opts?.replace) {
          window.history.replaceState(null, '', path);
        } else {
          window.history.pushState(null, '', path);
        }
      }
    },
    []
  );

  /**
   * Forgets a product that no longer exists, wherever it was deleted from -
   * this tab, another tab, or out from under a running job.
   */
  const removeProduct = useCallback(
    (productId: number) => {
      setProducts((prev) => prev.filter((p) => p.id !== productId));
      setOpenProduct((prev) => (prev && prev.id === productId ? null : prev));
      // Leave for the empty state now rather than letting the stale-id effect
      // notice a render later, which would first fire a doomed request for a
      // product we already know is gone.
      if (selectedIdRef.current === productId) navigateToProduct(null, { replace: true });
    },
    [navigateToProduct]
  );

  // Identifies the most recent product load, so a response that has been
  // superseded - by navigating on, or by a resync overtaking it - is discarded
  // instead of overwriting whatever is on screen now.
  const loadSeq = useRef(0);

  /**
   * Fetches one product's full detail. `silent` is for a background resync,
   * where the product is already on screen: no spinner, and a failure leaves
   * what the user is looking at alone rather than replacing it with an error.
   */
  const loadProduct = useCallback(async (id: number, opts?: { silent?: boolean }) => {
    const seq = ++loadSeq.current;
    if (!opts?.silent) setIsLoadingProduct(true);

    try {
      const res = await fetch(`/api/products/${id}`);
      // A 404/500 still parses as JSON, but an HTML error page does not - treat
      // both as a failed load rather than as "no product".
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data.product) {
        throw new Error(data?.error || `Could not load product #${id}.`);
      }
      if (seq !== loadSeq.current) return;
      // Merged, not assigned: a resync can finish after a job event that is
      // newer than the snapshot the server built for this response.
      setOpenProduct((prev) =>
        prev && prev.id === id
          ? mergeProduct(prev, data.product, data.product.job)
          : (data.product as Product)
      );
      setProductLoadError(null);
    } catch (err: any) {
      if (seq !== loadSeq.current) return;
      console.error('Failed to load product', err);
      if (!opts?.silent) setProductLoadError(err?.message || 'Could not reach the server.');
    } finally {
      if (seq === loadSeq.current && !opts?.silent) setIsLoadingProduct(false);
    }
  }, []);

  /**
   * Applies a job - and, when the event carries one, the product it belongs to -
   * to both the catalog row and the open detail. Keyed by product id rather than
   * by "is it selected", so a job on a product other than the open one still
   * updates its row.
   */
  const applyJob = useCallback(
    (job: Job, summary?: ProductSummary | null, product?: Product) => {
      // An explicit null (rather than an absent summary, as in the snapshot)
      // means the row is gone: the product was deleted while its job was still
      // running, which no product_deleted event covers.
      if (summary === null) {
        removeProduct(job.productId);
        return;
      }

      setProducts((prev) => {
        const index = prev.findIndex((p) => p.id === job.productId);
        if (index === -1) {
          // A product this tab has never seen - created in another tab, or by
          // another user. Insert it rather than dropping the event on the floor.
          return summary ? insertSummary(prev, { ...summary, job }) : prev;
        }
        const next = mergeSummary(prev[index], summary, job);
        if (next === prev[index]) return prev;
        const copy = prev.slice();
        copy[index] = next;
        return copy;
      });

      // `product` is present only when this client is the one watching it. For
      // every other product there is nothing to merge into but the job, which
      // is exactly what the sidebar row needs and all it has room for.
      setOpenProduct((prev) =>
        prev && prev.id === job.productId ? mergeProduct(prev, product, job) : prev
      );
    },
    [removeProduct]
  );

  // Settings now live in the database, not localStorage. Secrets are never part
  // of this object - the server only reports that one is set.
  const [appSettings, setAppSettings] = useState<AppSettings>({
    openAiModel: '',
    openAiModelEffective: '',
    imageDeliveryMode: '',
    openAiKeySet: false,
    openAiKeyHint: '',
  });

  // The configured WooCommerce stores. Owned here rather than inside the
  // settings modal because the deliver button needs the same list, and the two
  // must not disagree about which store is the default.
  const [wpSites, setWpSites] = useState<WpSite[]>([]);

  // Modal Visibility States
  // ImageImproveModal is mounted inside ProductWorkspace itself, not here - it
  // only ever needs the currently selected product.
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);

  // Multi-File Upload Modal State
  const [uploadModalState, setUploadModalState] = useState<{
    isOpen: boolean;
    mode: 'create_product' | 'add_to_product';
  }>({
    isOpen: false,
    mode: 'create_product',
  });

  // Delete confirmation. One shared piece of state so the workspace's header
  // button and the sidebar's per-row trash icon open the exact same modal.
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; title: string } | null>(null);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Initial Data Fetching
  // DEFERRED: WooCommerce config is no longer fetched - it is not stored yet.
  useEffect(() => {
    fetchProducts();
    fetchSettings();
    fetchWpSites();
  }, []);

  // Back/forward: the browser has already changed the URL by the time this
  // fires, so just re-read it - no history call here, or we'd push a new
  // entry on top of the one the user just navigated to.
  useEffect(() => {
    const onPopState = () => {
      setSelectedProductId(parseProductIdFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // A URL can reference a product that no longer exists (deleted, or just a
  // bad copy-paste) - once the catalog has actually loaded, fall back to "/"
  // rather than leaving the workspace stuck looking for it forever.
  useEffect(() => {
    if (!productsLoaded || selectedProductId === null) return;
    if (!products.some((p) => p.id === selectedProductId)) {
      navigateToProduct(null, { replace: true });
    }
  }, [productsLoaded, products, selectedProductId]);

  // Loads the full product (all images) whenever the selection changes. Skips
  // the request when openProduct already matches - a direct mutation (upload,
  // improve) sets openProduct itself in the same tick it navigates, so this
  // would otherwise re-fetch data the caller already has.
  //
  // openProduct is deliberately not in the dependency array: it changes on
  // every fetch this effect itself makes, and including it would fire the
  // effect again right after, in a loop, once the fetched id matches.
  useEffect(() => {
    if (selectedProductId === null) {
      // Abandon any load still in flight, then clear the in-flight flag: its
      // own .finally() will now see itself superseded and skip, so without this
      // the workspace would sit on a spinner forever instead of the empty state.
      loadSeq.current += 1;
      setOpenProduct(null);
      setIsLoadingProduct(false);
      setProductLoadError(null);
      return;
    }
    if (openProduct?.id === selectedProductId) return;

    // Drop the previously open product before fetching the new one. Keeping it
    // would render the old title and images under the new URL for the length of
    // the request - and leave them there permanently if the request fails.
    setOpenProduct(null);
    setProductLoadError(null);
    void loadProduct(selectedProductId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProductId, productReloadKey]);

  // Live job status over SSE. One-directional, and EventSource reconnects by
  // itself - we only need to resync state after a gap.
  //
  // The event carries the whole product because the pipeline adds images as it
  // runs: names, optimized copies and generated images all arrive mid-job. See
  // applyJob above, which the REST handlers share so that a response and an
  // event racing each other resolve the same way whichever arrives first.
  const hadStreamError = useRef(false);

  useEffect(() => {
    // ?watch tells the server which product's full detail this client can
    // actually use, so the image rows go to one connection instead of all of
    // them. An EventSource cannot send anything upstream, so changing what we
    // watch means re-opening the stream - which is why the selection is in the
    // dependencies below. It is one request per navigation, and closing a
    // stream deliberately fires no 'error', so this never trips the resync.
    const source = new EventSource(
      selectedProductId === null
        ? '/api/jobs/stream'
        : `/api/jobs/stream?watch=${selectedProductId}`
    );

    source.addEventListener('snapshot', (e) => {
      try {
        const { jobs } = JSON.parse((e as MessageEvent).data) as { jobs: Job[] };
        jobs.forEach((job) => applyJob(job));
      } catch (err) {
        console.error('Bad job snapshot', err);
      }
    });

    source.addEventListener('job', (e) => {
      try {
        const event = JSON.parse((e as MessageEvent).data) as JobEvent;
        applyJob(event.job, event.summary, event.product);
      } catch (err) {
        console.error('Bad job event', err);
      }
    });

    // Someone deleted a product - possibly in this tab, in which case the row is
    // already gone and this is a no-op.
    source.addEventListener('product_deleted', (e) => {
      try {
        const { productId } = JSON.parse((e as MessageEvent).data) as { productId: number };
        removeProduct(productId);
      } catch (err) {
        console.error('Bad product_deleted event', err);
      }
    });

    source.addEventListener('open', () => {
      // Events emitted while we were disconnected are gone, so re-read the truth.
      if (hadStreamError.current) {
        hadStreamError.current = false;
        fetchProducts();
        // The catalog alone is not the whole truth: a run adds images to the
        // open product as it goes, and those arrive only as job events. Without
        // this the workspace keeps whatever it had before the drop - and the
        // load effect will not re-fetch a product it already holds.
        const openId = selectedIdRef.current;
        if (openId !== null) void loadProduct(openId, { silent: true });
      }
    });

    source.addEventListener('error', () => {
      hadStreamError.current = true;
    });

    return () => source.close();
  }, [selectedProductId, applyJob, loadProduct, removeProduct]);

  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/settings');
      const data = await res.json();
      if (data.success && data.settings) {
        setAppSettings(data.settings);
      }
    } catch (err) {
      console.error('Failed to fetch settings', err);
    }
  };

  const fetchWpSites = async () => {
    try {
      const res = await fetch('/api/wp-sites');
      const data = await res.json();
      if (data.success && Array.isArray(data.sites)) {
        setWpSites(data.sites);
      }
    } catch (err) {
      console.error('Failed to fetch WooCommerce stores', err);
    }
  };

  const fetchProducts = async () => {
    try {
      const res = await fetch('/api/products');
      const data = await res.json();
      if (data.success && Array.isArray(data.products)) {
        // Deliberately no auto-select here - the app opens on the "Add New
        // Product" empty state rather than jumping into whatever product
        // happens to be first. (A product id already in the URL is handled
        // separately, by the stale-id effect below.)
        setProducts(data.products);
        setProductsLoaded(true);
      }
    } catch (err) {
      // Left un-loaded on purpose - see the productsLoaded declaration. A failed
      // list must not make a product in the URL look deleted.
      console.error('Failed to fetch products', err);
    }
  };

  // Save Settings. Returns whether the write succeeded so the modal can report it.
  // The response carries the new public settings (never the API key itself).
  const handleSaveSettings = async (update: SettingsUpdate): Promise<boolean> => {
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      });
      const data = await res.json();
      if (data.success && data.settings) {
        setAppSettings(data.settings);
        return true;
      }
      return false;
    } catch (err) {
      console.error('Failed to save settings', err);
      return false;
    }
  };

  // Applies a product returned by the server (the API always sends the full
  // product back) - these calls only ever concern the currently open product.
  //
  // Merged rather than assigned: this response and a job event can be in flight
  // together, and the response carries whatever the server saw when it built it.
  // Overwriting unconditionally is how a final-set toggle reverts on screen a
  // moment after the user clicks it.
  const applyProduct = (product: Product) => {
    setOpenProduct((prev) =>
      prev && prev.id === product.id ? mergeProduct(prev, product, product.job) : product
    );
    setProducts((prev) => {
      const index = prev.findIndex((p) => p.id === product.id);
      if (index === -1) return insertSummary(prev, summarizeProduct(product));
      const next = mergeSummary(prev[index], summarizeProduct(product), product.job);
      if (next === prev[index]) return prev;
      const copy = prev.slice();
      copy[index] = next;
      return copy;
    });
  };

  // Local-only product edits. Nothing beyond the title is stored yet, so this
  // updates React state without persisting - see DEFERRED note in server.ts.
  const handleUpdateProduct = (updated: Product) => {
    applyProduct(updated);
  };

  // Job actions. The resulting status arrives over SSE, so these only need to
  // surface a failure to start/stop.
  const startJob = async (url: string): Promise<string | null> => {
    try {
      const res = await fetch(url, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.job) {
        // Through the same merge as an event: the job's first SSE event can
        // easily beat this response back, and it is the newer one.
        applyJob(data.job);
        return null;
      }
      return data.error || 'Could not start the job.';
    } catch (err: any) {
      console.error('Failed to start job', err);
      return 'Could not reach the server.';
    }
  };

  // `run` picks the whole pipeline or a single step of it; they all queue the
  // same way, so the tracker follows a one-step run exactly as it follows a full
  // one.
  const handleRunJob = (
    productId: number,
    run: JobRun = 'all'
  ): Promise<string | null> => startJob(`/api/products/${productId}/jobs?run=${run}`);

  const handleStopJob = async (jobId: number): Promise<string | null> => {
    try {
      const res = await fetch(`/api/jobs/${jobId}/stop`, { method: 'POST' });
      const data = await res.json();
      return data.success ? null : data.error || 'Could not stop the job.';
    } catch (err: any) {
      console.error('Failed to stop job', err);
      return 'Could not reach the server.';
    }
  };

  // Accepts either a full Product (the workspace header button) or a
  // ProductSummary (the sidebar row) - the confirmation dialog only needs id/title.
  const handleRequestDeleteProduct = (product: { id: number; title: string }) => {
    setDeleteError(null);
    setDeleteTarget(product);
  };

  const handleCancelDeleteProduct = () => {
    if (isDeletingProduct) return; // Ignore backdrop/close clicks mid-delete.
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const handleConfirmDeleteProduct = async () => {
    if (!deleteTarget) return;
    setIsDeletingProduct(true);
    setDeleteError(null);

    try {
      const res = await fetch(`/api/products/${deleteTarget.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) {
        setDeleteError(data.error || 'Failed to delete product.');
        return;
      }

      // Drops the row and, if it was the open one, returns to the empty state -
      // not into whichever product happens to be first, which is arbitrary, is
      // not necessarily even visible under the current search, and is not what
      // a delete asked for. The server's product_deleted event says the same
      // thing to every other tab, and arrives back here as a no-op.
      removeProduct(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      console.error('Failed to delete product', err);
      setDeleteError('Could not reach the server.');
    } finally {
      setIsDeletingProduct(false);
    }
  };

  // Upload Complete Callback from MultiFileUploadModal. The server always
  // returns the full product, so set it as the open detail directly rather
  // than letting the fetch-on-select effect re-request it a moment later.
  const handleUploadSuccess = (product: Product) => {
    setOpenProduct(product);
    // upsert, not prepend: the identification job this upload kicks off can get
    // its first event to us before this runs, and that event now inserts the
    // row itself - prepending on top of it would duplicate the product.
    setProducts((prev) => upsertSummary(prev, summarizeProduct(product)));
    if (uploadModalState.mode === 'create_product') {
      navigateToProduct(product.id);
    }
  };

  return (
    <div className="h-screen bg-slate-50 flex flex-col font-sans antialiased text-slate-900 overflow-hidden">
      
      {/* Main App Layout: Sidebar + Product Workspace */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden h-full">
        
        {/* Left Product Catalog List */}
        <ProductSidebar
          products={products}
          selectedProductId={selectedProductId}
          onSelectProduct={(id) => navigateToProduct(id)}
          onGoHome={() => navigateToProduct(null)}
          onOpenNewProductModal={() =>
            setUploadModalState({ isOpen: true, mode: 'create_product' })
          }
          onOpenSettingsModal={() => setIsSettingsModalOpen(true)}
          onRequestDeleteProduct={handleRequestDeleteProduct}
        />

        {/* Central Workspace Detail View */}
        {/* DEFERRED: the WooCommerce / final-set callbacks are gone - those
            routes return 501 and their buttons render disabled. */}
        <ProductWorkspace
          product={openProduct}
          isLoadingProduct={isLoadingProduct}
          productLoadError={productLoadError}
          onRetryLoadProduct={() => setProductReloadKey((k) => k + 1)}
          onUpdateProduct={handleUpdateProduct}
          onApplyProduct={applyProduct}
          onRunJob={handleRunJob}
          onStopJob={handleStopJob}
          onOpenUploadModal={() =>
            setUploadModalState({ isOpen: true, mode: 'add_to_product' })
          }
          onRequestDeleteProduct={handleRequestDeleteProduct}
          sites={wpSites}
        />

      </div>

      {/* Modals */}
      <MultiFileUploadModal
        isOpen={uploadModalState.isOpen}
        onClose={() => setUploadModalState((prev) => ({ ...prev, isOpen: false }))}
        mode={uploadModalState.mode}
        targetProduct={openProduct}
        onUploadSuccess={handleUploadSuccess}
      />

      <DeleteProductConfirmModal
        product={deleteTarget}
        isDeleting={isDeletingProduct}
        error={deleteError}
        onConfirm={handleConfirmDeleteProduct}
        onCancel={handleCancelDeleteProduct}
      />

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        settings={appSettings}
        onSave={handleSaveSettings}
        sites={wpSites}
        onSitesChange={setWpSites}
      />

    </div>
  );
}
