import React, { useState, useEffect, useRef } from 'react';
import { ProductSidebar } from './components/ProductSidebar';
import { ProductWorkspace } from './components/ProductWorkspace';
import { MultiFileUploadModal } from './components/MultiFileUploadModal';
import { DeleteProductConfirmModal } from './components/DeleteProductConfirmModal';
import { SettingsModal, AppSettings, SettingsUpdate } from './components/SettingsModal';
import { Product, Job, JobEvent } from './types';


export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);

  // Settings now live in the database, not localStorage. The API key is never
  // part of this object - the server only reports that one is set.
  const [appSettings, setAppSettings] = useState<AppSettings>({
    openAiModel: '',
    openAiModelEffective: '',
    imageDeliveryMode: '',
    openAiKeySet: false,
    openAiKeyHint: '',
  });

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
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Initial Data Fetching
  // DEFERRED: WooCommerce config is no longer fetched - it is not stored yet.
  useEffect(() => {
    fetchProducts();
    fetchSettings();
  }, []);

  // Live job status over SSE. One-directional, and EventSource reconnects by
  // itself - we only need to resync state after a gap.
  const hadStreamError = useRef(false);

  useEffect(() => {
    const source = new EventSource('/api/jobs/stream');

    // The event carries the whole product because the pipeline adds images as it
    // runs - names, optimized copies and generated images all arrive mid-job.
    const applyJob = (job: Job, product?: Product | null) => {
      setProducts((prev) =>
        prev.map((p) =>
          p.id === job.productId ? { ...(product ?? p), job } : p
        )
      );
    };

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
        applyJob(event.job, event.product);
      } catch (err) {
        console.error('Bad job event', err);
      }
    });

    source.addEventListener('open', () => {
      // Events emitted while we were disconnected are gone, so re-read the truth.
      if (hadStreamError.current) {
        hadStreamError.current = false;
        fetchProducts();
      }
    });

    source.addEventListener('error', () => {
      hadStreamError.current = true;
    });

    return () => source.close();
  }, []);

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

  const fetchProducts = async () => {
    try {
      const res = await fetch('/api/products');
      const data = await res.json();
      if (data.success && Array.isArray(data.products)) {
        // Deliberately no auto-select here - the app opens on the "Add New
        // Product" empty state rather than jumping into whatever product
        // happens to be first.
        setProducts(data.products);
      }
    } catch (err) {
      console.error('Failed to fetch products', err);
    }
  };

  const selectedProduct = products.find((p) => p.id === selectedProductId) || null;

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

  // Applies a product returned by the server (the API always sends the full product back).
  const applyProduct = (product: Product) => {
    setProducts((prev) => prev.map((p) => (p.id === product.id ? product : p)));
  };

  // Local-only product edits. Nothing beyond the title is stored yet, so this
  // updates React state without persisting - see DEFERRED note in server.ts.
  const handleUpdateProduct = (updated: Product) => {
    applyProduct(updated);
  };

  // Job actions. The resulting status arrives over SSE, so these only need to
  // surface a failure to start/stop.
  const handleRunJob = async (productId: number): Promise<string | null> => {
    try {
      const res = await fetch(`/api/products/${productId}/jobs`, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.job) {
        setProducts((prev) =>
          prev.map((p) => (p.id === productId ? { ...p, job: data.job } : p))
        );
        return null;
      }
      return data.error || 'Could not start the job.';
    } catch (err: any) {
      console.error('Failed to start job', err);
      return 'Could not reach the server.';
    }
  };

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

  const handleRequestDeleteProduct = (product: Product) => {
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

      const remaining = products.filter((p) => p.id !== deleteTarget.id);
      setProducts(remaining);
      setSelectedProductId((prev) =>
        prev === deleteTarget.id ? (remaining[0]?.id ?? null) : prev
      );
      setDeleteTarget(null);
    } catch (err) {
      console.error('Failed to delete product', err);
      setDeleteError('Could not reach the server.');
    } finally {
      setIsDeletingProduct(false);
    }
  };

  // Upload Complete Callback from MultiFileUploadModal
  const handleUploadSuccess = (product: Product) => {
    if (uploadModalState.mode === 'create_product') {
      setProducts((prev) => [product, ...prev]);
      setSelectedProductId(product.id);
    } else {
      setProducts((prev) => prev.map((p) => (p.id === product.id ? product : p)));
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
          onSelectProduct={(id) => setSelectedProductId(id)}
          onOpenNewProductModal={() =>
            setUploadModalState({ isOpen: true, mode: 'create_product' })
          }
          onOpenSettingsModal={() => setIsSettingsModalOpen(true)}
          onRequestDeleteProduct={handleRequestDeleteProduct}
        />

        {/* Central Workspace Detail View */}
        {/* DEFERRED: the AI pipeline / WooCommerce callbacks are gone -
            those routes return 501 and their buttons render disabled. */}
        <ProductWorkspace
          product={selectedProduct}
          onUpdateProduct={handleUpdateProduct}
          onApplyProduct={applyProduct}
          onRunJob={handleRunJob}
          onStopJob={handleStopJob}
          onOpenUploadModal={() =>
            setUploadModalState({ isOpen: true, mode: 'add_to_product' })
          }
          onOpenNewProductModal={() =>
            setUploadModalState({ isOpen: true, mode: 'create_product' })
          }
          onRequestDeleteProduct={handleRequestDeleteProduct}
        />

      </div>

      {/* Modals */}
      <MultiFileUploadModal
        isOpen={uploadModalState.isOpen}
        onClose={() => setUploadModalState((prev) => ({ ...prev, isOpen: false }))}
        mode={uploadModalState.mode}
        targetProduct={selectedProduct}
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
      />

    </div>
  );
}
