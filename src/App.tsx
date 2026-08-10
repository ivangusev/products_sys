import React, { useState, useEffect } from 'react';
import { ProductSidebar } from './components/ProductSidebar';
import { ProductWorkspace } from './components/ProductWorkspace';
import { ImageImproveModal } from './components/ImageImproveModal';
import { MultiFileUploadModal } from './components/MultiFileUploadModal';
import { SettingsModal, AppSettings } from './components/SettingsModal';
import { Product, ProductImage, ImageSource, ImageTag } from './types';

export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);

  // App & Model Settings State
  const [appSettings, setAppSettings] = useState<AppSettings>(() => {
    const saved = localStorage.getItem('app_settings');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // Fallback default
      }
    }
    return {
      openAiKey: '',
      openAiModel: 'gpt-5',
      wooConfig: {
        storeUrl: 'https://my-woocommerce-store.com',
        consumerKey: 'ck_sample_123',
        consumerSecret: 'cs_sample_456',
        autoPublish: true,
        targetCategory: 'Home & Furniture',
      },
    };
  });

  // Modal Visibility States
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [improveTargetImg, setImproveTargetImg] = useState<ProductImage | null>(null);
  
  // Multi-File Upload Modal State
  const [uploadModalState, setUploadModalState] = useState<{
    isOpen: boolean;
    mode: 'create_product' | 'add_to_product';
  }>({
    isOpen: false,
    mode: 'create_product',
  });

  // Initial Data Fetching
  useEffect(() => {
    fetchProducts();
    fetchWooConfig();
  }, []);

  const fetchProducts = async () => {
    try {
      const res = await fetch('/api/products');
      const data = await res.json();
      if (data.success && Array.isArray(data.products)) {
        setProducts(data.products);
        if (data.products.length > 0 && !selectedProductId) {
          setSelectedProductId(data.products[0].id);
        }
      }
    } catch (err) {
      console.error('Failed to fetch products', err);
    }
  };

  const fetchWooConfig = async () => {
    try {
      const res = await fetch('/api/woocommerce/config');
      const data = await res.json();
      if (data.success && data.config) {
        setAppSettings((prev) => ({
          ...prev,
          wooConfig: data.config,
        }));
      }
    } catch (err) {
      console.error('Failed to fetch woo config', err);
    }
  };

  const selectedProduct = products.find((p) => p.id === selectedProductId) || null;

  // Save Settings handler
  const handleSaveSettings = async (newSettings: AppSettings) => {
    setAppSettings(newSettings);
    localStorage.setItem('app_settings', JSON.stringify(newSettings));

    // Also persist WooCommerce config to server endpoint if changed
    try {
      await fetch('/api/woocommerce/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newSettings.wooConfig),
      });
    } catch (err) {
      console.error('Failed to sync woo config to server', err);
    }
  };

  // Product CRUD & Pipeline Handlers
  const handleUpdateProduct = (updated: Product) => {
    setProducts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    fetch(`/api/products/${updated.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    }).catch(console.error);
  };

  const handleDeleteProduct = async (productId: string) => {
    setProducts((prev) => prev.filter((p) => p.id !== productId));
    if (selectedProductId === productId) {
      const remaining = products.filter((p) => p.id !== productId);
      setSelectedProductId(remaining.length > 0 ? remaining[0].id : null);
    }
    await fetch(`/api/products/${productId}`, { method: 'DELETE' });
  };

  const handleImproveImage = async (
    imageId: string,
    prompt: string
  ) => {
    if (!selectedProductId) return;

    const res = await fetch(`/api/products/${selectedProductId}/images/${imageId}/improve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, targetSource: 'gpt_enhanced', newTag: 'lifestyle' }),
    });
    const data = await res.json();
    if (data.success && data.product) {
      setProducts((prev) => prev.map((p) => (p.id === data.product.id ? data.product : p)));
    }
  };

  const handleRunAiEnhanceAll = async (productId: string) => {
    const res = await fetch(`/api/products/${productId}/ai-enhance-all`, {
      method: 'POST',
    });
    const data = await res.json();
    if (data.success && data.product) {
      setProducts((prev) => prev.map((p) => (p.id === data.product.id ? data.product : p)));
    }
  };

  const handleRunNasBridgePipeline = async (productId: string) => {
    const res = await fetch(`/api/products/${productId}/nasbridge-pipeline`, {
      method: 'POST',
    });
    const data = await res.json();
    if (data.success && data.product) {
      setProducts((prev) => prev.map((p) => (p.id === data.product.id ? data.product : p)));
    }
  };

  const handleAutoCreateFinalSet = async (productId: string) => {
    const res = await fetch(`/api/products/${productId}/auto-final-set`, {
      method: 'POST',
    });
    const data = await res.json();
    if (data.success && data.product) {
      setProducts((prev) => prev.map((p) => (p.id === data.product.id ? data.product : p)));
    }
  };

  const handleDeliverToWooCommerce = async (productId: string) => {
    const res = await fetch(`/api/woocommerce/deliver/${productId}`, {
      method: 'POST',
    });
    const data = await res.json();
    if (data.success && data.product) {
      setProducts((prev) => prev.map((p) => (p.id === data.product.id ? data.product : p)));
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
        />

        {/* Central Workspace Detail View */}
        <ProductWorkspace
          product={selectedProduct}
          onUpdateProduct={handleUpdateProduct}
          onOpenImproveModal={(img) => setImproveTargetImg(img)}
          onRunAiEnhanceAll={handleRunAiEnhanceAll}
          onRunNasBridgePipeline={handleRunNasBridgePipeline}
          onAutoCreateFinalSet={handleAutoCreateFinalSet}
          onDeliverToWooCommerce={handleDeliverToWooCommerce}
          onDeleteProduct={handleDeleteProduct}
          onOpenUploadModal={() =>
            setUploadModalState({ isOpen: true, mode: 'add_to_product' })
          }
        />

      </div>

      {/* Modals */}
      <ImageImproveModal
        image={improveTargetImg}
        productTitle={selectedProduct?.title || 'Product'}
        isOpen={!!improveTargetImg}
        onClose={() => setImproveTargetImg(null)}
        onImprove={handleImproveImage}
      />

      <MultiFileUploadModal
        isOpen={uploadModalState.isOpen}
        onClose={() => setUploadModalState((prev) => ({ ...prev, isOpen: false }))}
        mode={uploadModalState.mode}
        targetProduct={selectedProduct}
        onUploadSuccess={handleUploadSuccess}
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
